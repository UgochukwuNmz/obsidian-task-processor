import { App, Plugin, PluginSettingTab, Setting, TFile, Notice } from 'obsidian';
import {
	TaskProcessorSettings,
	DEFAULT_SETTINGS,
	Task,
	TaskProperties,
	PropertyDefinition,
	isSelectProperty,
	TimeframeValue,
	EffortValue,
} from './src/types';
import { ProcessorModal } from './src/ProcessorModal';
import { WriteQueue } from './src/WriteQueue';
import { SettingsValidator } from './src/SettingsValidator';
import { SettingsTab } from './src/SettingsTab';

export default class TaskProcessorPlugin extends Plugin {
	settings: TaskProcessorSettings = DEFAULT_SETTINGS;
	writeQueue: WriteQueue | null = null;
	validator: SettingsValidator = new SettingsValidator();

	async onload() {
		await this.loadSettings();

		// Initialize write queue
		this.writeQueue = new WriteQueue(this.app);

		// Add command to process inbox
		this.addCommand({
			id: 'process-inbox-tasks',
			name: 'Process Inbox Tasks',
			callback: () => {
				this.openProcessorModal();
			},
		});

		// Add settings tab
		this.addSettingTab(new SettingsTab(this.app, this));

		// Add ribbon icon with inbox count
		this.addRibbonIcon('inbox', 'Process Inbox', async () => {
			this.openProcessorModal();
		});
	}

	onunload() {
		// Plugin unloaded
	}

	async loadSettings() {
		const loaded = await this.loadData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}


	openProcessorModal() {
		if (!this.writeQueue) {
			new Notice('Task Processor not initialized');
			return;
		}
		new ProcessorModal(this.app, this, this.writeQueue).open();
	}

	// ============================================================================
	// Task Query Methods
	// ============================================================================

	async getInboxTasks(): Promise<Task[]> {
		const tasks: Task[] = [];
		const files = this.app.vault.getMarkdownFiles();

		for (const file of files) {
			// Check if file is a task (has #todo tag)
			const cache = this.app.metadataCache.getFileCache(file);
			if (!cache?.frontmatter) continue;

			const frontmatter = cache.frontmatter;

			// Check for #todo tag
			const tags = frontmatter.tags || [];
			const hasTodoTag = Array.isArray(tags)
				? tags.includes('todo')
				: tags === 'todo';

			if (!hasTodoTag) continue;

			// Skip archived tasks
			const hasArchiveTag = Array.isArray(tags)
				? tags.includes('archive')
				: tags === 'archive';

			if (hasArchiveTag) continue;

			// Check if task is not done
			if (frontmatter.status === 'done' || frontmatter.status === 'completed') continue;

			// Check if any required property is missing
			const missingRequired = this.isMissingRequiredProperties(frontmatter);
			if (!missingRequired) continue;

			// Build task object
			const task: Task = {
				file,
				title: file.basename,
				properties: this.extractProperties(frontmatter),
				mtime: file.stat.mtime,
			};

			tasks.push(task);
		}

		// Sort by creation date (oldest first)
		tasks.sort((a, b) => {
			const aDate = a.properties.date_created || '';
			const bDate = b.properties.date_created || '';
			return aDate.localeCompare(bDate);
		});

		return tasks;
	}

	private isMissingRequiredProperties(frontmatter: any): boolean {
		const requiredProps = this.settings.propertyDefinitions.filter(p => p.required);

		for (const prop of requiredProps) {
			const value = frontmatter[prop.frontmatterKey];

			if (prop.type === 'select' || prop.type === 'text' || prop.type === 'date') {
				if (!value || value === '') return true;
			} else if (prop.type === 'multiselect') {
				if (!value || (Array.isArray(value) && value.length === 0)) return true;
			}
		}

		return false;
	}

	private extractProperties(frontmatter: any): TaskProperties {
		return {
			timeframe: frontmatter.timeframe,
			effort: frontmatter.effort,
			projects: frontmatter.projects,
			source: frontmatter.source,
			status: frontmatter.status,
			priority: frontmatter.priority,
			date_created: frontmatter.date_created,
			date_modified: frontmatter.date_modified,
			date_due: frontmatter.date_due,
			date_scheduled: frontmatter.date_scheduled,
			tags: frontmatter.tags,
		};
	}

	// ============================================================================
	// Project Suggestions
	// ============================================================================

	async getProjectSuggestions(): Promise<string[]> {
		const projects = new Set<string>();
		const files = this.app.vault.getMarkdownFiles();

		for (const file of files) {
			const cache = this.app.metadataCache.getFileCache(file);
			if (!cache?.frontmatter?.projects) continue;

			const fileProjects = cache.frontmatter.projects;
			if (Array.isArray(fileProjects)) {
				for (const project of fileProjects) {
					// Extract project name from wiki link
					const match = project.match(/\[\[(.*?)(?:\|.*?)?\]\]/);
					if (match) {
						projects.add(match[1]);
					} else {
						projects.add(project);
					}
				}
			}
		}

		return Array.from(projects).sort();
	}

	// ============================================================================
	// Undo Persistence
	// ============================================================================

	async loadUndoHistory(): Promise<any[]> {
		const data = await this.loadData();
		return data?.undoHistory || [];
	}

	async saveUndoHistory(history: any[]): Promise<void> {
		const data = await this.loadData() || {};
		data.undoHistory = history;
		await this.saveData(data);
	}
}