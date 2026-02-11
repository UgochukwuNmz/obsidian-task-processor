import { App, Modal, Setting, Notice } from 'obsidian';
import TaskProcessorPlugin from '../main';
import {
	PropertyDefinition,
	SelectPropertyDefinition,
	TextPropertyDefinition,
	DatePropertyDefinition,
	MultiselectPropertyDefinition,
	PropertyOption,
	isSelectProperty
} from './types';
import { SettingsValidator } from './SettingsValidator';

export class PropertyEditorModal extends Modal {
	plugin: TaskProcessorPlugin;
	property: PropertyDefinition | null;
	onSave: (property: PropertyDefinition) => void;
	validator: SettingsValidator;

	// Temporary state for editing
	tempProperty: Partial<PropertyDefinition>;
	tempOptions: PropertyOption[] = [];
	showAdvanced: boolean = false;
	isAutoSuggestedLabel: boolean = true; // Track if label is auto-suggested from key

	constructor(
		app: App,
		plugin: TaskProcessorPlugin,
		property: PropertyDefinition | null,
		onSave: (property: PropertyDefinition) => void
	) {
		super(app);
		this.plugin = plugin;
		this.property = property;
		this.onSave = onSave;
		this.validator = new SettingsValidator();

		// Initialize temp state
		if (property) {
			this.tempProperty = JSON.parse(JSON.stringify(property));
			if (property.type === 'select' || property.type === 'multiselect') {
				this.tempOptions = JSON.parse(JSON.stringify(property.options));
			}
		} else {
			// New property defaults
			this.tempProperty = {
				id: this.generateId(),
				label: '',
				type: 'select',
				required: false,
				visible: true,
				frontmatterKey: '',
				order: 0
			};
			this.tempOptions = [];
		}
	}

	private generateId(): string {
		return 'prop_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('tp-property-editor-modal');

		// Header
		contentEl.createEl('h2', {
			text: this.property ? `Edit Property: ${this.property.label}` : 'New Property'
		});

		// Validation errors (only render if there are errors)
		const errors = this.validateProperty();
		if (errors.length > 0) {
			const errorContainer = contentEl.createDiv({ cls: 'tp-validation-errors' });
			this.renderValidationErrors(errorContainer, errors);
		}

		// Basic settings
		this.renderBasicSettings(contentEl);

		// Advanced settings (collapsible)
		this.renderAdvancedSettings(contentEl);

		// Type-specific settings
		this.renderTypeSpecificSettings(contentEl);

		// Footer buttons
		this.renderFooter(contentEl);
	}

	private renderBasicSettings(container: HTMLElement) {
		container.createEl('h3', { text: 'Basic Settings' });

		const basicContainer = container.createDiv({ cls: 'tp-settings-section' });

		// 1. Frontmatter Key (PRIMARY - first field)
		new Setting(basicContainer)
			.setName('Frontmatter Key')
			.setDesc('Key used in YAML frontmatter (lowercase, underscores only)')
			.addText(text => text
				.setPlaceholder('e.g., energy_level')
				.setValue(this.tempProperty.frontmatterKey || '')
				.onChange(value => {
					const cleanKey = value.toLowerCase().replace(/[^a-z0-9_]/g, '_');
					this.tempProperty.frontmatterKey = cleanKey;
					// Auto-suggest Label if empty or matches previous auto-suggestion
					if (!this.tempProperty.label || this.isAutoSuggestedLabel) {
						this.tempProperty.label = this.keyToLabel(cleanKey);
						this.isAutoSuggestedLabel = true;
					}
					// NOTE: Don't call refresh() - causes cursor reset bug
				}));

		// 2. Label (auto-suggested from key)
		new Setting(basicContainer)
			.setName('Label')
			.setDesc('Display name (auto-suggested from frontmatter key)')
			.addText(text => text
				.setPlaceholder('e.g., Energy Level')
				.setValue(this.tempProperty.label || '')
				.onChange(value => {
					this.tempProperty.label = value;
					this.isAutoSuggestedLabel = false; // User manually edited
					// NOTE: Don't call refresh() - causes cursor reset bug
				}));

		// Type (now editable for all properties)
		new Setting(basicContainer)
			.setName('Type')
			.setDesc('Property type determines how it is displayed and edited')
			.addDropdown(dropdown => {
				dropdown
					.addOption('select', 'Select (single choice)')
					.addOption('text', 'Text Input')
					.addOption('date', 'Date')
					.addOption('multiselect', 'Multi-select (multiple choices)')
					.setValue(this.tempProperty.type || 'select')
					.onChange(value => {
						this.tempProperty.type = value as PropertyDefinition['type'];
						this.refresh();
					});
			});

		// Required
		new Setting(basicContainer)
			.setName('Required')
			.setDesc('Tasks missing this property will appear in inbox')
			.addToggle(toggle => toggle
				.setValue(this.tempProperty.required || false)
				.onChange(value => {
					this.tempProperty.required = value;
					this.refresh();
				}));

		// Visible
		new Setting(basicContainer)
			.setName('Visible')
			.setDesc('Show this property in the processing modal')
			.addToggle(toggle => toggle
				.setValue(this.tempProperty.visible !== false)
				.onChange(value => {
					this.tempProperty.visible = value;
					this.refresh();
				}));
	}

	private keyToLabel(key: string): string {
		// Convert frontmatter_key to Frontmatter Key
		return key
			.split('_')
			.map(word => word.charAt(0).toUpperCase() + word.slice(1))
			.join(' ');
	}

	private renderAdvancedSettings(container: HTMLElement) {
		const advancedHeader = container.createDiv({ cls: 'tp-collapsible-header' });
		advancedHeader.createEl('h3', { text: 'Advanced Settings' });

		const toggleBtn = advancedHeader.createEl('button', {
			text: this.showAdvanced ? '▼' : '▶',
			cls: 'tp-collapse-toggle'
		});

		toggleBtn.addEventListener('click', () => {
			this.showAdvanced = !this.showAdvanced;
			this.refresh();
		});

		if (!this.showAdvanced) return;

		const advancedContainer = container.createDiv({ cls: 'tp-settings-section' });

		// Property ID and Frontmatter Key removed - now in Basic Settings

		// Help text
		new Setting(advancedContainer)
			.setName('Help Text')
			.setDesc('Optional description shown as tooltip')
			.addTextArea(text => text
				.setPlaceholder('e.g., Set task priority level')
				.setValue(this.tempProperty.helpText || '')
				.onChange(value => {
					this.tempProperty.helpText = value;
				}));
	}

	private renderTypeSpecificSettings(container: HTMLElement) {
		const type = this.tempProperty.type;

		if (type === 'select' || type === 'multiselect') {
			this.renderSelectOptions(container);
		} else if (type === 'text') {
			this.renderTextSettings(container);
		} else if (type === 'date') {
			this.renderDateSettings(container);
		}
	}

	private renderSelectOptions(container: HTMLElement) {
		container.createEl('h3', { text: 'Options' });

		const optionsContainer = container.createDiv({ cls: 'tp-options-list' });

		// Render each option
		for (let i = 0; i < this.tempOptions.length; i++) {
			this.renderOptionRow(optionsContainer, i);
		}

		// Add option button
		const addBtn = container.createEl('button', {
			text: '+ Add Option',
			cls: 'tp-add-option-btn'
		});
		addBtn.addEventListener('click', () => {
			this.tempOptions.push({
				id: this.generateId(),
				value: '',
				label: '',
				shortcutKey: ''
			});
			this.refresh();
		});
	}

	private renderOptionRow(container: HTMLElement, index: number) {
		const option = this.tempOptions[index];
		const row = container.createDiv({ cls: 'tp-option-row' });

		// Label input
		const labelInput = row.createEl('input', {
			type: 'text',
			placeholder: 'Label',
			value: option.label,
			cls: 'tp-option-label-input'
		});
		labelInput.addEventListener('input', () => {
			option.label = labelInput.value;
			// Auto-generate value if empty
			if (!option.value) {
				option.value = this.generateOptionValue(labelInput.value);
			}
		});

		// Description input
		const descInput = row.createEl('input', {
			type: 'text',
			placeholder: 'Description (tooltip)',
			value: option.description || '',
			cls: 'tp-option-desc-input'
		});
		descInput.addEventListener('input', () => {
			option.description = descInput.value || undefined;
		});

		// Key group container - groups label and input together
		const keyGroup = row.createDiv({ cls: 'tp-option-key-group' });
		keyGroup.createEl('span', { text: 'KEY', cls: 'tp-option-key-label' });

		// Key input
		const keyInput = keyGroup.createEl('input', {
			type: 'text',
			placeholder: 'A',
			value: option.shortcutKey,
			cls: 'tp-option-key-input',
			attr: { maxlength: '1' }
		});
		keyInput.addEventListener('input', () => {
			option.shortcutKey = keyInput.value.toUpperCase();
		});

		// Delete button
		const deleteBtn = row.createEl('button', {
			cls: 'tp-option-delete-btn',
			attr: { 'aria-label': 'Delete option' }
		});
		deleteBtn.innerHTML = '×';
		deleteBtn.addEventListener('click', () => {
			this.tempOptions.splice(index, 1);
			this.refresh();
		});
	}

	private renderTextSettings(container: HTMLElement) {
		container.createEl('h3', { text: 'Text Input Settings' });

		const textContainer = container.createDiv({ cls: 'tp-settings-section' });

		// Shortcut key
		new Setting(textContainer)
			.setName('Shortcut Key')
			.setDesc('Single letter to open text input (e.g., U for URL)')
			.addText(text => text
				.setPlaceholder('U')
				.setValue((this.tempProperty as TextPropertyDefinition).shortcutKey || '')
				.onChange(value => {
					(this.tempProperty as TextPropertyDefinition).shortcutKey = value.toUpperCase().slice(0, 1);
					this.refresh();
				}));

		// Placeholder
		new Setting(textContainer)
			.setName('Placeholder')
			.setDesc('Hint text shown in empty input')
			.addText(text => text
				.setPlaceholder('e.g., Enter URL...')
				.setValue((this.tempProperty as TextPropertyDefinition).placeholder || '')
				.onChange(value => {
					(this.tempProperty as TextPropertyDefinition).placeholder = value;
				}));

		// Max length
		new Setting(textContainer)
			.setName('Max Length')
			.setDesc('Maximum characters (0 = unlimited)')
			.addText(text => text
				.setPlaceholder('0')
				.setValue(String((this.tempProperty as TextPropertyDefinition).maxLength || 0))
				.onChange(value => {
					const num = parseInt(value);
					if (!isNaN(num)) {
						(this.tempProperty as TextPropertyDefinition).maxLength = num;
					}
				}));
	}

	private renderDateSettings(container: HTMLElement) {
		container.createEl('h3', { text: 'Date Settings' });

		const dateContainer = container.createDiv({ cls: 'tp-settings-section' });

		// Shortcut key
		new Setting(dateContainer)
			.setName('Shortcut Key')
			.setDesc('Single letter to open date picker')
			.addText(text => text
				.setPlaceholder('D')
				.setValue((this.tempProperty as DatePropertyDefinition).shortcutKey || '')
				.onChange(value => {
					(this.tempProperty as DatePropertyDefinition).shortcutKey = value.toUpperCase().slice(0, 1);
					this.refresh();
				}));

		// Format
		new Setting(dateContainer)
			.setName('Date Format')
			.setDesc('Format for date display')
			.addDropdown(dropdown => {
				dropdown
					.addOption('YYYY-MM-DD', 'YYYY-MM-DD (ISO)')
					.addOption('MM/DD/YYYY', 'MM/DD/YYYY (US)')
					.setValue((this.tempProperty as DatePropertyDefinition).format || 'YYYY-MM-DD')
					.onChange(value => {
						(this.tempProperty as DatePropertyDefinition).format = value as 'YYYY-MM-DD' | 'MM/DD/YYYY';
					});
			});
	}

	private renderValidationErrors(container: HTMLElement, errors: string[]) {
		container.createEl('h4', { text: '⚠️ Validation Errors', cls: 'tp-validation-header' });

		const errorList = container.createEl('ul', { cls: 'tp-error-list' });
		for (const error of errors) {
			errorList.createEl('li', { text: error, cls: 'tp-error-item' });
		}
	}

	private validateProperty(): string[] {
		const errors: string[] = [];

		if (!this.tempProperty.label) {
			errors.push('Label is required');
		}

		if (!this.tempProperty.frontmatterKey) {
			errors.push('Frontmatter key is required');
		} else {
			const keyValidation = this.validator.validateFrontmatterKey(this.tempProperty.frontmatterKey);
			if (!keyValidation.valid) {
				errors.push(keyValidation.error!);
			}
		}

		const type = this.tempProperty.type;

		if (type === 'select' || type === 'multiselect') {
			if (this.tempOptions.length === 0) {
				errors.push('At least one option is required');
			}

			// Check for duplicate shortcut keys
			const keys = new Set<string>();
			for (const option of this.tempOptions) {
				if (!option.label) {
					errors.push('All options must have labels');
				}
				if (!option.shortcutKey) {
					errors.push(`Option "${option.label || 'unnamed'}" needs a shortcut key`);
				} else if (keys.has(option.shortcutKey)) {
					errors.push(`Duplicate shortcut key: ${option.shortcutKey}`);
				} else {
					keys.add(option.shortcutKey);
				}
			}
		} else if (type === 'text' || type === 'date') {
			const shortcutKey = (this.tempProperty as TextPropertyDefinition).shortcutKey;
			if (!shortcutKey) {
				errors.push('Shortcut key is required');
			} else {
				const keyValidation = this.validator.validateShortcutKey(shortcutKey);
				if (!keyValidation.valid) {
					errors.push(keyValidation.error!);
				}
			}
		}

		return errors;
	}

	private renderFooter(container: HTMLElement) {
		const footer = container.createDiv({ cls: 'modal-button-container' });

		// Cancel button
		const cancelBtn = footer.createEl('button', { text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());

		// Save button
		const saveBtn = footer.createEl('button', {
			text: 'Save',
			cls: 'mod-cta'
		});
		saveBtn.addEventListener('click', () => {
			const errors = this.validateProperty();
			if (errors.length > 0) {
				new Notice('Please fix validation errors');
				return;
			}

			// Build final property
			const finalProp = this.buildFinalProperty();
			this.onSave(finalProp);
			this.close();
		});
	}

	private buildFinalProperty(): PropertyDefinition {
		const base = {
			id: this.tempProperty.id!,
			label: this.tempProperty.label!,
			required: this.tempProperty.required || false,
			visible: this.tempProperty.visible !== false,
			frontmatterKey: this.tempProperty.frontmatterKey!,
			order: this.tempProperty.order || 0,
			helpText: this.tempProperty.helpText
		};

		const type = this.tempProperty.type!;

		if (type === 'select') {
			return {
				...base,
				type: 'select',
				options: this.tempOptions,
				defaultValue: (this.tempProperty as SelectPropertyDefinition).defaultValue
			} as SelectPropertyDefinition;
		} else if (type === 'text') {
			return {
				...base,
				type: 'text',
				shortcutKey: (this.tempProperty as TextPropertyDefinition).shortcutKey || '',
				placeholder: (this.tempProperty as TextPropertyDefinition).placeholder,
				maxLength: (this.tempProperty as TextPropertyDefinition).maxLength
			} as TextPropertyDefinition;
		} else if (type === 'date') {
			return {
				...base,
				type: 'date',
				shortcutKey: (this.tempProperty as DatePropertyDefinition).shortcutKey || '',
				format: (this.tempProperty as DatePropertyDefinition).format || 'YYYY-MM-DD'
			} as DatePropertyDefinition;
		} else if (type === 'multiselect') {
			return {
				...base,
				type: 'multiselect',
				options: this.tempOptions,
				maxSelections: (this.tempProperty as MultiselectPropertyDefinition).maxSelections
			} as MultiselectPropertyDefinition;
		}

		throw new Error('Invalid property type');
	}

	private generateFrontmatterKey(label: string): string {
		return label.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/^_+|_+$/g, '');
	}

	private generateOptionValue(label: string): string {
		return label.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/^-+|-+$/g, '');
	}

	private getTypeLabel(type: string): string {
		const labels: Record<string, string> = {
			'select': 'Select (single choice)',
			'text': 'Text Input',
			'date': 'Date',
			'multiselect': 'Multi-select (multiple choices)'
		};
		return labels[type] || type;
	}

	private refresh() {
		this.onOpen();
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}
