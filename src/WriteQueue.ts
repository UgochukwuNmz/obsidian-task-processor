import { App, TFile } from 'obsidian';
import { FrontmatterUpdates, WriteOperation, UndoEntry } from './types';

// ============================================================================
// Write Queue - Prevents Race Conditions
// ============================================================================

export class WriteQueue {
	private queue: WriteOperation[] = [];
	private processing = false;
	private app: App;
	private checkpoints: Map<string, UndoEntry[]> = new Map();

	constructor(app: App) {
		this.app = app;
	}

	// ============================================================================
	// Queue Operations
	// ============================================================================

	async enqueue(file: TFile, updates: FrontmatterUpdates, expectedMtime: number): Promise<void> {
		return new Promise((resolve, reject) => {
			this.queue.push({
				file,
				updates,
				expectedMtime,
				resolve,
				reject,
			});
			this.processQueue();
		});
	}

	private async processQueue(): Promise<void> {
		if (this.processing || this.queue.length === 0) {
			return;
		}

		this.processing = true;

		while (this.queue.length > 0) {
			const operation = this.queue.shift()!;
			try {
				await this.executeWrite(operation);
				operation.resolve();
			} catch (error) {
				operation.reject(error as Error);
			}
		}

		this.processing = false;
	}

	// ============================================================================
	// Write Execution with Optimistic Locking
	// ============================================================================

	private async executeWrite(operation: WriteOperation): Promise<void> {
		const { file, updates, expectedMtime } = operation;

		// Initial check for sync conflicts (optimistic locking)
		const initialMtime = file.stat.mtime;
		if (initialMtime !== expectedMtime) {
			throw new SyncConflictError(
				`File "${file.basename}" was modified externally`,
				file,
				expectedMtime,
				initialMtime
			);
		}

		// Read current content
		let content: string;
		try {
			content = await this.app.vault.read(file);
		} catch (e) {
			throw new Error(`Failed to read file: ${(e as Error).message}`);
		}

		// Parse and update frontmatter
		const updatedContent = this.updateFrontmatter(content, updates);

		// FINAL CHECK: Re-validate mtime immediately before write
		// This closes the race condition window between read and write
		const currentMtime = file.stat.mtime;
		if (currentMtime !== expectedMtime) {
			throw new SyncConflictError(
				`File "${file.basename}" was modified between read and write`,
				file,
				expectedMtime,
				currentMtime
			);
		}

		// Write atomically using vault.process for safety
		try {
			await this.app.vault.process(file, () => updatedContent);
		} catch (e) {
			throw new Error(`Failed to write file: ${(e as Error).message}`);
		}
	}

	private updateFrontmatter(content: string, updates: FrontmatterUpdates): string {
		// Match YAML frontmatter
		const frontmatterRegex = /^---\n([\s\S]*?)\n---/;
		const match = content.match(frontmatterRegex);

		if (!match) {
			// No frontmatter exists, create it
			const newFrontmatter = this.objectToYaml(updates);
			return `---\n${newFrontmatter}---\n\n${content}`;
		}

		// Parse existing frontmatter
		const existingYaml = match[1];
		const existingData = this.parseYaml(existingYaml);

		// Merge updates with special handling for undefined (property deletion)
		const mergedData = { ...existingData };
		for (const [key, value] of Object.entries(updates)) {
			if (value === undefined) {
				// undefined means delete the property entirely
				delete mergedData[key];
			} else {
				mergedData[key] = value;
			}
		}

		// Also update date_modified
		mergedData.date_modified = this.formatDateTime(new Date());

		// Convert back to YAML
		const newYaml = this.objectToYaml(mergedData);

		// Replace frontmatter in content
		return content.replace(frontmatterRegex, `---\n${newYaml}---`);
	}

	// Simple YAML parser (handles basic cases)
	private parseYaml(yaml: string): Record<string, any> {
		const result: Record<string, any> = {};
		const lines = yaml.split('\n');
		let currentKey: string | null = null;
		let currentArray: string[] | null = null;

		for (const line of lines) {
			// Skip empty lines
			if (line.trim() === '') continue;

			// Check for array item
			if (line.match(/^\s+-\s/)) {
				if (currentKey && currentArray) {
					const value = line.replace(/^\s+-\s/, '').trim();
					// Handle wiki links
					const linkMatch = value.match(/"\[\[(.*?)\]\]"/);
					if (linkMatch) {
						currentArray.push(`[[${linkMatch[1]}]]`);
					} else {
						currentArray.push(value.replace(/^["']|["']$/g, ''));
					}
				}
				continue;
			}

			// Check for key-value pair
			const kvMatch = line.match(/^([a-zA-Z_][a-zA-Z0-9_]*):\s*(.*)?$/);
			if (kvMatch) {
				// Save previous array if exists
				if (currentKey && currentArray) {
					result[currentKey] = currentArray;
				}

				currentKey = kvMatch[1];
				const value = kvMatch[2]?.trim();

				if (value === '' || value === undefined) {
					// Could be start of array or empty value
					currentArray = [];
				} else {
					currentArray = null;
					// Parse the value
					result[currentKey] = this.parseYamlValue(value);
				}
			}
		}

		// Save last array if exists
		if (currentKey && currentArray) {
			result[currentKey] = currentArray;
		}

		return result;
	}

	private parseYamlValue(value: string): any {
		// Handle null/empty
		if (value === '' || value === 'null' || value === '~') {
			return null;
		}

		// Handle booleans
		if (value === 'true') return true;
		if (value === 'false') return false;

		// Handle numbers
		if (/^-?\d+$/.test(value)) return parseInt(value, 10);
		if (/^-?\d+\.\d+$/.test(value)) return parseFloat(value);

		// Handle quoted strings
		if ((value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))) {
			return value.slice(1, -1);
		}

		// Handle inline arrays
		if (value.startsWith('[') && value.endsWith(']')) {
			const inner = value.slice(1, -1);
			if (inner.trim() === '') return [];
			return inner.split(',').map(v => this.parseYamlValue(v.trim()));
		}

		// Handle wiki links
		if (value.startsWith('[[') && value.endsWith(']]')) {
			return value;
		}

		return value;
	}

	private objectToYaml(obj: Record<string, any>): string {
		const lines: string[] = [];

		for (const [key, value] of Object.entries(obj)) {
			if (value === null || value === undefined) {
				lines.push(`${key}:`);
			} else if (Array.isArray(value)) {
				if (value.length === 0) {
					lines.push(`${key}: []`);
				} else {
					lines.push(`${key}:`);
					for (const item of value) {
						// Handle wiki links in arrays
						if (typeof item === 'string' && item.startsWith('[[')) {
							lines.push(`  - "${item}"`);
						} else {
							lines.push(`  - ${this.formatYamlValue(item)}`);
						}
					}
				}
			} else if (typeof value === 'object') {
				lines.push(`${key}:`);
				for (const [subKey, subValue] of Object.entries(value)) {
					lines.push(`  ${subKey}: ${this.formatYamlValue(subValue)}`);
				}
			} else {
				lines.push(`${key}: ${this.formatYamlValue(value)}`);
			}
		}

		return lines.join('\n') + '\n';
	}

	private formatYamlValue(value: any): string {
		if (value === null || value === undefined) {
			return '';
		}
		if (typeof value === 'boolean') {
			return value ? 'true' : 'false';
		}
		if (typeof value === 'number') {
			return value.toString();
		}
		if (typeof value === 'string') {
			// Check if string needs quoting
			const needsQuoting = value.includes(':') || value.includes('#') ||
				value.includes('\n') || value.includes('\r') || value.includes('\\') ||
				value.startsWith(' ') || value.endsWith(' ') ||
				value.startsWith('"') || value.startsWith("'") ||
				value === 'true' || value === 'false' || value === 'null';

			if (needsQuoting) {
				// Escape backslashes first, then other special characters
				const escaped = value
					.replace(/\\/g, '\\\\')
					.replace(/"/g, '\\"')
					.replace(/\n/g, '\\n')
					.replace(/\r/g, '\\r')
					.replace(/\t/g, '\\t');
				return `"${escaped}"`;
			}
			return value;
		}
		return String(value);
	}

	private formatDateTime(date: Date): string {
		const year = date.getFullYear();
		const month = String(date.getMonth() + 1).padStart(2, '0');
		const day = String(date.getDate()).padStart(2, '0');
		const hours = String(date.getHours()).padStart(2, '0');
		const minutes = String(date.getMinutes()).padStart(2, '0');
		return `${year}-${month}-${day} ${hours}:${minutes}`;
	}

	// ============================================================================
	// Batch Operations with Checkpoints
	// ============================================================================

	createCheckpoint(name: string): void {
		this.checkpoints.set(name, []);
	}

	addToCheckpoint(name: string, entry: UndoEntry): void {
		const checkpoint = this.checkpoints.get(name);
		if (checkpoint) {
			checkpoint.push(entry);
		}
	}

	async rollbackTo(name: string): Promise<void> {
		const entries = this.checkpoints.get(name);
		if (!entries) {
			throw new Error(`Checkpoint "${name}" not found`);
		}

		// Rollback in reverse order
		for (const entry of entries.reverse()) {
			const file = this.app.vault.getAbstractFileByPath(entry.filePath);
			if (file instanceof TFile) {
				await this.enqueue(
					file,
					{ [entry.property]: entry.oldValue },
					file.stat.mtime
				);
			}
		}

		this.checkpoints.delete(name);
	}

	clearCheckpoint(name: string): void {
		this.checkpoints.delete(name);
	}

	// ============================================================================
	// Retry with Exponential Backoff
	// ============================================================================

	async enqueueWithRetry(
		file: TFile,
		updates: FrontmatterUpdates,
		expectedMtime: number,
		maxRetries = 3
	): Promise<void> {
		let lastError: Error | null = null;
		let delay = 100; // Start with 100ms

		for (let attempt = 0; attempt < maxRetries; attempt++) {
			try {
				// Refresh mtime on retry
				const currentMtime = attempt === 0 ? expectedMtime : file.stat.mtime;
				await this.enqueue(file, updates, currentMtime);
				return;
			} catch (error) {
				lastError = error as Error;

				// Don't retry sync conflicts - let the UI handle them
				if (error instanceof SyncConflictError) {
					throw error;
				}

				// Wait before retry with exponential backoff
				if (attempt < maxRetries - 1) {
					await new Promise(resolve => setTimeout(resolve, delay));
					delay *= 2; // Double the delay each time
				}
			}
		}

		throw lastError || new Error('Write failed after retries');
	}
}

// ============================================================================
// Custom Error Types
// ============================================================================

export class SyncConflictError extends Error {
	file: TFile;
	expectedMtime: number;
	actualMtime: number;

	constructor(message: string, file: TFile, expectedMtime: number, actualMtime: number) {
		super(message);
		this.name = 'SyncConflictError';
		this.file = file;
		this.expectedMtime = expectedMtime;
		this.actualMtime = actualMtime;
	}
}
