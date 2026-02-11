import { App, Modal, PluginSettingTab, Setting, Notice } from 'obsidian';
import TaskProcessorPlugin from '../main';
import {
	TaskProcessorSettings,
	PropertyDefinition,
	SelectPropertyDefinition,
	TextPropertyDefinition,
	DatePropertyDefinition,
	MultiselectPropertyDefinition,
	DEFAULT_PROPERTY_DEFINITIONS,
	DEFAULT_SETTINGS,
	isSelectProperty
} from './types';
import { PropertyEditorModal } from './PropertyEditorModal';

export class SettingsTab extends PluginSettingTab {
	plugin: TaskProcessorPlugin;
	dragSourceIndex: number | null = null;

	constructor(app: App, plugin: TaskProcessorPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		const settings = this.plugin.settings;

		// Header
		containerEl.createEl('h2', { text: 'Task Processor Settings' });

		// Task Filter section (placeholder for future feature)
		this.renderCollapsibleSection(
			containerEl,
			'task-filter',
			'Task Filter',
			'Define which notes appear in your inbox',
			(content) => this.displayTaskFilter(content, settings)
		);

		// Property Definitions section
		this.renderCollapsibleSection(
			containerEl,
			'property-definitions',
			'Property Definitions',
			'Configure properties shown in the processing modal',
			(content) => this.displayPropertyDefinitions(content, settings)
		);

		// Processing Behavior section
		this.renderCollapsibleSection(
			containerEl,
			'processing-behavior',
			'Processing Behavior',
			'Control how tasks are processed and displayed',
			(content) => this.displayProcessingBehavior(content, settings)
		);

		// Completion section (placeholder for future feature)
		this.renderCollapsibleSection(
			containerEl,
			'completion',
			'Completion',
			'Configure task completion behavior',
			(content) => this.displayCompletion(content, settings)
		);

		// Display section
		this.renderCollapsibleSection(
			containerEl,
			'display',
			'Display',
			'Customize how task information is displayed',
			(content) => this.displayDisplay(content, settings)
		);

		// Advanced section
		this.renderCollapsibleSection(
			containerEl,
			'advanced',
			'Advanced',
			'Import/export settings, reset defaults, and manage onboarding',
			(content) => this.displayAdvanced(content, settings)
		);
	}

	private renderCollapsibleSection(
		container: HTMLElement,
		id: string,
		title: string,
		description: string,
		renderContent: (container: HTMLElement) => void
	) {
		const settings = this.plugin.settings as TaskProcessorSettings;
		const isExpanded = settings.expandedSettingsSections.includes(id);

		// Section container
		const section = container.createDiv({ cls: 'tp-settings-collapsible-section' });

		// Header (clickable)
		const header = section.createDiv({ cls: 'tp-settings-section-header' });
		header.addEventListener('click', async () => {
			// Toggle expanded state
			if (settings.expandedSettingsSections.includes(id)) {
				settings.expandedSettingsSections = settings.expandedSettingsSections.filter(s => s !== id);
			} else {
				settings.expandedSettingsSections.push(id);
			}
			await this.plugin.saveSettings();
			this.display(); // Refresh to show/hide content
		});

		// Chevron icon
		const chevron = header.createSpan({
			cls: 'tp-settings-chevron',
			text: isExpanded ? '▼' : '▶'
		});

		// Title
		header.createEl('h3', {
			text: title,
			cls: 'tp-settings-section-title'
		});

		// Description
		section.createEl('p', {
			text: description,
			cls: 'tp-settings-section-description'
		});

		// Content (only render if expanded)
		if (isExpanded) {
			const contentContainer = section.createDiv({ cls: 'tp-settings-section-content' });
			renderContent(contentContainer);
		}
	}

	private displayTaskFilter(containerEl: HTMLElement, settings: TaskProcessorSettings) {
		// Placeholder for future task filter configuration (item #14)
		const placeholder = containerEl.createDiv({ cls: 'tp-settings-placeholder' });
		placeholder.createEl('p', {
			text: '🚧 Task filter configuration coming soon',
			cls: 'tp-placeholder-message'
		});
		placeholder.createEl('p', {
			text: 'This will allow you to define custom rules for which notes appear in your inbox.',
			cls: 'setting-item-description'
		});
	}

	private displayPropertyDefinitions(containerEl: HTMLElement, settings: TaskProcessorSettings) {
		// Property list container
		const listContainer = containerEl.createDiv({ cls: 'tp-property-list' });

		// Render each property
		const sortedProps = [...settings.propertyDefinitions].sort((a, b) => a.order - b.order);

		for (let i = 0; i < sortedProps.length; i++) {
			const prop = sortedProps[i];
			this.renderPropertyRow(listContainer, prop, i, settings);
		}

		// Add custom property button
		new Setting(containerEl)
			.setName('Add custom property')
			.setDesc('Create a new property with custom options')
			.addButton(button => button
				.setButtonText('+ Add Property')
				.setCta()
				.onClick(() => {
					new PropertyEditorModal(
						this.app,
						this.plugin,
						null,
						(updatedProp) => {
							// Add new property
							const maxOrder = Math.max(...settings.propertyDefinitions.map(p => p.order), 0);
							updatedProp.order = maxOrder + 1;
							settings.propertyDefinitions.push(updatedProp);
							this.plugin.saveSettings();
							this.display(); // Refresh
							new Notice('Property added');
						}
					).open();
				}));
	}

	private renderPropertyRow(
		container: HTMLElement,
		prop: PropertyDefinition,
		index: number,
		settings: TaskProcessorSettings
	) {
		const row = container.createDiv({ cls: 'tp-property-row' });
		row.draggable = true;
		row.dataset.index = String(index);

		// Drag handle
		row.createDiv({ cls: 'tp-drag-handle', text: '⠿' });

		// Drag events for reordering
		row.addEventListener('dragstart', (e) => {
			this.dragSourceIndex = index;
			row.addClass('tp-dragging');
			e.dataTransfer?.setData('text/plain', String(index));
		});

		row.addEventListener('dragend', () => {
			row.removeClass('tp-dragging');
			this.dragSourceIndex = null;
		});

		row.addEventListener('dragover', (e) => {
			e.preventDefault();
			if (this.dragSourceIndex !== index) {
				row.addClass('tp-drag-over');
			}
		});

		row.addEventListener('dragleave', () => {
			row.removeClass('tp-drag-over');
		});

		row.addEventListener('drop', async (e) => {
			e.preventDefault();
			row.removeClass('tp-drag-over');

			const sourceIndex = parseInt(e.dataTransfer?.getData('text/plain') || '-1');
			const targetIndex = index;

			if (sourceIndex !== -1 && sourceIndex !== targetIndex) {
				await this.reorderProperties(sourceIndex, targetIndex, settings);
			}
		});

		// Property info
		const info = row.createDiv({ cls: 'tp-property-info' });

		const nameEl = info.createDiv({ cls: 'tp-property-name' });
		nameEl.createSpan({ text: prop.label });

		const detailsEl = info.createDiv({ cls: 'tp-property-details' });
		detailsEl.createSpan({
			cls: 'tp-property-type',
			text: this.getPropertyTypeLabel(prop)
		});
		detailsEl.createSpan({ text: ' • ' });
		detailsEl.createSpan({
			cls: 'tp-property-key',
			text: prop.frontmatterKey
		});

		// Toggles and actions container
		const toggles = row.createDiv({ cls: 'tp-property-toggles' });

		// Required toggle
		const requiredToggle = toggles.createDiv({ cls: 'tp-toggle-container' });
		requiredToggle.createSpan({ text: 'Required', cls: 'tp-toggle-label' });
		const requiredCheckbox = requiredToggle.createEl('input', {
			type: 'checkbox',
			cls: 'tp-toggle-input'
		});
		requiredCheckbox.checked = prop.required;
		requiredCheckbox.addEventListener('change', async () => {
			prop.required = requiredCheckbox.checked;
			await this.plugin.saveSettings();
			this.display(); // Refresh to update visual state
			new Notice(`${prop.label} is now ${prop.required ? 'required' : 'optional'}`);
		});

		// Make entire toggle container clickable
		requiredToggle.addEventListener('click', (e) => {
			e.stopPropagation(); // Prevent row click
			if (e.target !== requiredCheckbox) {
				requiredCheckbox.click();
			}
		});

		// Visible toggle
		const visibleToggle = toggles.createDiv({ cls: 'tp-toggle-container' });
		visibleToggle.createSpan({ text: 'Visible', cls: 'tp-toggle-label' });
		const visibleCheckbox = visibleToggle.createEl('input', {
			type: 'checkbox',
			cls: 'tp-toggle-input'
		});
		visibleCheckbox.checked = prop.visible;
		visibleCheckbox.addEventListener('change', async () => {
			prop.visible = visibleCheckbox.checked;
			await this.plugin.saveSettings();
			this.display(); // Refresh to show fade effect immediately
			new Notice(`${prop.label} is now ${prop.visible ? 'visible' : 'hidden'}`);
		});

		// Make entire toggle container clickable
		visibleToggle.addEventListener('click', (e) => {
			e.stopPropagation(); // Prevent row click
			if (e.target !== visibleCheckbox) {
				visibleCheckbox.click();
			}
		});

		// Delete button (inline after toggles, hover-only)
		const deleteBtn = toggles.createEl('button', {
			text: '✕',
			cls: 'tp-property-delete',
			attr: { 'aria-label': `Delete ${prop.label} property` }
		});
		deleteBtn.addEventListener('click', (e) => {
			e.stopPropagation(); // Prevent row click from opening modal

			// Check usage before deletion
			const usageCount = this.getPropertyUsageCount(prop.frontmatterKey);

			// Confirm deletion
			const modal = new DeleteConfirmModal(
				this.app,
				prop.label,
				usageCount,
				() => {
					// Remove property
					settings.propertyDefinitions = settings.propertyDefinitions
						.filter(p => p.id !== prop.id);
					this.plugin.saveSettings();
					this.display(); // Refresh
					new Notice(`${prop.label} deleted`);
				}
			);
			modal.open();
		});

		// Row click handler - open PropertyEditorModal
		row.addEventListener('click', (e) => {
			// Don't open modal if clicking toggle containers or delete button
			const target = e.target as HTMLElement;
			if (target.closest('.tp-toggle-container, .tp-property-delete')) {
				return;
			}

			new PropertyEditorModal(
				this.app,
				this.plugin,
				prop,
				(updatedProp) => {
					// Replace property
					const idx = settings.propertyDefinitions.findIndex(p => p.id === prop.id);
					if (idx !== -1) {
						settings.propertyDefinitions[idx] = updatedProp;
						this.plugin.saveSettings();
						this.display(); // Refresh
						new Notice('Property updated');
					}
				}
			).open();
		});

		// Add faded appearance for hidden properties
		if (!prop.visible) {
			row.addClass('tp-property-row-hidden');
		}
	}

	private async reorderProperties(from: number, to: number, settings: TaskProcessorSettings) {
		const props = settings.propertyDefinitions;
		const [moved] = props.splice(from, 1);
		props.splice(to, 0, moved);

		// Update order values to match new position
		props.forEach((p, i) => p.order = i);

		await this.plugin.saveSettings();
		this.display(); // Refresh UI
	}

	private getPropertyUsageCount(frontmatterKey: string): number {
		let count = 0;

		const files = this.app.vault.getMarkdownFiles();
		for (const file of files) {
			const cache = this.app.metadataCache.getFileCache(file);
			if (cache?.frontmatter && frontmatterKey in cache.frontmatter) {
				const value = cache.frontmatter[frontmatterKey];
				// Count as used if value exists and is not empty
				if (value !== null && value !== undefined && value !== '') {
					count++;
				}
			}
		}

		return count;
	}

	private getPropertyTypeLabel(prop: PropertyDefinition): string {
		// Simplified lowercase labels for visual hierarchy
		return prop.type;
	}

	private displayProcessingBehavior(containerEl: HTMLElement, settings: TaskProcessorSettings) {
		new Setting(containerEl)
			.setName('Auto-advance when complete')
			.setDesc('Automatically save and move to next task when all required properties are filled (400ms delay, cancellable)')
			.addToggle(toggle => toggle
				.setValue(settings.autoAdvanceOnComplete)
				.onChange(async (value) => {
					settings.autoAdvanceOnComplete = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Show session summary')
			.setDesc('Display statistics when completing a processing session')
			.addToggle(toggle => toggle
				.setValue(settings.showSessionSummary)
				.onChange(async (value) => {
					settings.showSessionSummary = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Show tutorial hints')
			.setDesc('Display helpful tips during processing')
			.addToggle(toggle => toggle
				.setValue(settings.showTutorialHints)
				.onChange(async (value) => {
					settings.showTutorialHints = value;
					await this.plugin.saveSettings();
				}));

		// Confirmation Dialogs subsection
		containerEl.createEl('h4', { text: 'Confirmation Dialogs', cls: 'tp-settings-subsection' });

		containerEl.createEl('p', {
			text: 'Choose which actions require confirmation before executing.',
			cls: 'setting-item-description'
		});

		// Navigation Actions group
		containerEl.createEl('h5', { text: 'Navigation Actions', cls: 'tp-settings-group-label' });

		new Setting(containerEl)
			.setName('Confirm before deferring tasks')
			.setDesc('Show confirmation when deferring a task (first Tab press)')
			.addToggle(toggle => toggle
				.setValue(settings.confirmations.defer)
				.onChange(async (value) => {
					settings.confirmations.defer = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Confirm before dismissing tasks')
			.setDesc('Show confirmation when dismissing a task (second Tab press)')
			.addToggle(toggle => toggle
				.setValue(settings.confirmations.dismiss)
				.onChange(async (value) => {
					settings.confirmations.dismiss = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Confirm before archiving tasks')
			.setDesc('Show confirmation when adding archive tag')
			.addToggle(toggle => toggle
				.setValue(settings.confirmations.archive)
				.onChange(async (value) => {
					settings.confirmations.archive = value;
					await this.plugin.saveSettings();
				}));

		// Session Management group
		containerEl.createEl('h5', { text: 'Session Management', cls: 'tp-settings-group-label' });

		new Setting(containerEl)
			.setName('Confirm when closing with unsaved changes')
			.setDesc('Prompt to save changes before ending session')
			.addToggle(toggle => toggle
				.setValue(settings.confirmations.endSession)
				.onChange(async (value) => {
					settings.confirmations.endSession = value;
					await this.plugin.saveSettings();
				}));

		// Destructive Actions group
		containerEl.createEl('h5', { text: 'Destructive Actions', cls: 'tp-settings-group-label' });

		new Setting(containerEl)
			.setName('Confirm before deleting tasks')
			.setDesc('Show confirmation when moving task to trash (recommended)')
			.addToggle(toggle => toggle
				.setValue(settings.confirmations.delete)
				.onChange(async (value) => {
					settings.confirmations.delete = value;
					await this.plugin.saveSettings();
				}));
	}

	private displayCompletion(containerEl: HTMLElement, settings: TaskProcessorSettings) {
		// Placeholder for future completion configuration (item #5)
		const placeholder = containerEl.createDiv({ cls: 'tp-settings-placeholder' });
		placeholder.createEl('p', {
			text: '🚧 Completion configuration coming soon',
			cls: 'tp-placeholder-message'
		});
		placeholder.createEl('p', {
			text: 'This will allow you to configure task completion behavior and required properties.',
			cls: 'setting-item-description'
		});
	}

	private displayDisplay(containerEl: HTMLElement, settings: TaskProcessorSettings) {
		new Setting(containerEl)
			.setName('Due date property key')
			.setDesc('Override the frontmatter key for due dates. Leave empty to auto-detect (checks: date_due, due_date, due, deadline in order).')
			.addText(text => text
				.setPlaceholder('Auto-detect')
				.setValue(settings.dueDateKey || '')
				.onChange(async (value) => {
					settings.dueDateKey = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Hidden tags')
			.setDesc('Tags to exclude from metadata display (comma-separated, e.g., "todo, task")')
			.addText(text => text
				.setPlaceholder('todo, task')
				.setValue((settings.hiddenTags || []).join(', '))
				.onChange(async (value) => {
					settings.hiddenTags = value
						.split(',')
						.map(t => t.trim())
						.filter(t => t.length > 0);
					await this.plugin.saveSettings();
				}));
	}

	private displayAdvanced(containerEl: HTMLElement, settings: TaskProcessorSettings) {
		// Import/Export subsection
		containerEl.createEl('h4', { text: 'Import / Export' });

		// Export button
		new Setting(containerEl)
			.setName('Export settings')
			.setDesc('Download your property definitions as JSON')
			.addButton(button => button
				.setButtonText('Export')
				.onClick(() => {
					this.exportSettings(settings);
				}));

		// Import button
		new Setting(containerEl)
			.setName('Import settings')
			.setDesc('Load property definitions from JSON file')
			.addButton(button => button
				.setButtonText('Import')
				.onClick(() => {
					this.importSettings(settings);
				}));

		// Reset subsection
		containerEl.createEl('h4', { text: 'Reset' });

		// Reset to defaults
		new Setting(containerEl)
			.setName('Reset to defaults')
			.setDesc('⚠️ This will delete all custom properties and restore default settings')
			.addButton(button => button
				.setButtonText('Reset')
				.setWarning()
				.onClick(() => {
					const modal = new ResetConfirmModal(
						this.app,
						() => {
							// Reset to defaults
							this.plugin.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
							this.plugin.saveSettings();
							this.display(); // Refresh
							new Notice('Settings reset to defaults');
						}
					);
					modal.open();
				}));

		// Reset onboarding
		new Setting(containerEl)
			.setName('Reset onboarding')
			.setDesc('Show the welcome screen again next time')
			.addButton(button => button
				.setButtonText('Reset')
				.onClick(async () => {
					settings.hasCompletedOnboarding = false;
					await this.plugin.saveSettings();
					new Notice('Onboarding reset');
				}));
	}

	private exportSettings(settings: TaskProcessorSettings) {
		const exportData = {
			propertyDefinitions: settings.propertyDefinitions,
			exportDate: new Date().toISOString(),
			pluginVersion: this.plugin.manifest.version
		};

		const json = JSON.stringify(exportData, null, 2);
		const blob = new Blob([json], { type: 'application/json' });
		const url = URL.createObjectURL(blob);

		const a = document.createElement('a');
		a.href = url;
		a.download = `task-processor-settings-${Date.now()}.json`;
		a.click();

		URL.revokeObjectURL(url);
		new Notice('Settings exported');
	}

	private importSettings(settings: TaskProcessorSettings) {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = 'application/json';

		input.addEventListener('change', async (e) => {
			const file = (e.target as HTMLInputElement).files?.[0];
			if (!file) return;

			try {
				const text = await file.text();
				const data = JSON.parse(text);

				// Validate property definitions array exists and not empty
				if (!Array.isArray(data.propertyDefinitions) || data.propertyDefinitions.length === 0) {
					new Notice('Invalid settings file: no property definitions found');
					return;
				}

				// Validate settings structure with SettingsValidator
				const tempSettings = {
					...DEFAULT_SETTINGS,
					propertyDefinitions: data.propertyDefinitions
				};

				const validation = this.plugin.validator.validateSettings(tempSettings);

				if (!validation.valid) {
					const errorList = validation.errors
						.slice(0, 5) // Show first 5 errors
						.map(e => `• ${e.message}`)
						.join('\n');
					const moreErrors = validation.errors.length > 5 ? `\n...and ${validation.errors.length - 5} more errors` : '';

					new Notice(`Import failed:\n${errorList}${moreErrors}`, 8000);
					console.error('Import validation errors:', validation.errors);
					return;
				}

				// Show warnings if any
				if (validation.warnings.length > 0) {
					const warningList = validation.warnings
						.map(w => `• ${w.message}`)
						.join('\n');
					console.warn('Import warnings:', warningList);
				}

				// Replace property definitions
				settings.propertyDefinitions = data.propertyDefinitions;
				await this.plugin.saveSettings();
				this.display(); // Refresh
				new Notice('Settings imported successfully');
			} catch (error) {
				console.error('Import error:', error);
				new Notice('Failed to import settings: Invalid file format or corrupted data');
			}
		});

		input.click();
	}
}

// Delete confirmation modal
class DeleteConfirmModal extends Modal {
	propertyName: string;
	usageCount: number;
	onConfirm: () => void;

	constructor(app: App, propertyName: string, usageCount: number, onConfirm: () => void) {
		super(app);
		this.propertyName = propertyName;
		this.usageCount = usageCount;
		this.onConfirm = onConfirm;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('tp-confirm-modal');

		contentEl.createEl('h2', { text: 'Delete Property?', cls: 'tp-confirm-title' });

		// Main warning message
		const message = contentEl.createDiv({ cls: 'tp-confirm-message' });
		message.appendText(`Are you sure you want to delete "${this.propertyName}"?`);

		// Show usage warning if property is used
		if (this.usageCount > 0) {
			const usageWarning = contentEl.createDiv({ cls: 'tp-warning-box' });
			usageWarning.createEl('strong', { text: `This property is used by ${this.usageCount} task${this.usageCount === 1 ? '' : 's'}.` });

			const consequence = contentEl.createDiv({ cls: 'tp-confirm-message' });
			consequence.appendText('Values will remain in task frontmatter but cannot be edited or displayed in the processor.');
		} else {
			contentEl.createDiv({ cls: 'tp-confirm-message', text: 'This property is not currently used by any tasks.' });
		}

		contentEl.createDiv({ cls: 'tp-confirm-message', text: 'This action cannot be undone.' });

		const buttonContainer = contentEl.createDiv({ cls: 'tp-confirm-buttons' });

		// Primary: Delete (destructive)
		const confirmBtn = buttonContainer.createEl('button', {
			text: 'Delete',
			cls: 'tp-confirm-btn-primary tp-confirm-btn-destructive'
		});
		confirmBtn.addEventListener('click', () => {
			this.onConfirm();
			this.close();
		});
		const confirmHint = confirmBtn.createDiv({ cls: 'tp-confirm-btn-hint' });
		confirmHint.appendText('↩');

		// Secondary: Cancel
		const cancelBtn = buttonContainer.createEl('button', {
			text: 'Cancel',
			cls: 'tp-confirm-btn-tertiary'
		});
		cancelBtn.addEventListener('click', () => this.close());
		const cancelHint = cancelBtn.createSpan({ cls: 'tp-confirm-btn-hint-inline' });
		cancelHint.appendText(' Esc');

		// Focus primary button
		confirmBtn.focus();

		// Keyboard shortcuts
		this.scope.register([], 'Enter', () => {
			this.onConfirm();
			this.close();
			return false;
		});

		this.scope.register([], 'Escape', () => {
			this.close();
			return false;
		});
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}

// Reset confirmation modal
class ResetConfirmModal extends Modal {
	onConfirm: () => void;

	constructor(app: App, onConfirm: () => void) {
		super(app);
		this.onConfirm = onConfirm;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('tp-confirm-modal');

		contentEl.createEl('h2', { text: 'Reset to Defaults?', cls: 'tp-confirm-title' });

		const warningBox = contentEl.createDiv({ cls: 'tp-warning-box' });
		warningBox.createEl('strong', { text: 'This will:' });
		const list = warningBox.createEl('ul', { cls: 'tp-warning-list' });
		list.createEl('li', { text: 'Delete all custom properties' });
		list.createEl('li', { text: 'Restore default keybindings' });
		list.createEl('li', { text: 'Reset all settings to defaults' });

		contentEl.createDiv({ cls: 'tp-confirm-message', text: 'This action cannot be undone.' });

		const buttonContainer = contentEl.createDiv({ cls: 'tp-confirm-buttons' });

		// Primary: Reset (destructive)
		const confirmBtn = buttonContainer.createEl('button', {
			text: 'Reset All',
			cls: 'tp-confirm-btn-primary tp-confirm-btn-destructive'
		});
		confirmBtn.addEventListener('click', () => {
			this.onConfirm();
			this.close();
		});
		const confirmHint = confirmBtn.createDiv({ cls: 'tp-confirm-btn-hint' });
		confirmHint.appendText('↩');

		// Secondary: Cancel
		const cancelBtn = buttonContainer.createEl('button', {
			text: 'Cancel',
			cls: 'tp-confirm-btn-tertiary'
		});
		cancelBtn.addEventListener('click', () => this.close());
		const cancelHint = cancelBtn.createSpan({ cls: 'tp-confirm-btn-hint-inline' });
		cancelHint.appendText(' Esc');

		// Focus primary button
		confirmBtn.focus();

		// Keyboard shortcuts
		this.scope.register([], 'Enter', () => {
			this.onConfirm();
			this.close();
			return false;
		});

		this.scope.register([], 'Escape', () => {
			this.close();
			return false;
		});
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}
