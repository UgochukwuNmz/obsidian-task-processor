import { App, Modal, Setting } from 'obsidian';
import { DatePropertyDefinition } from './types';

export class DatePickerModal extends Modal {
	property: DatePropertyDefinition;
	currentDate: string;
	onSelect: (date: string) => void;

	constructor(
		app: App,
		property: DatePropertyDefinition,
		currentDate: string,
		onSelect: (date: string) => void
	) {
		super(app);
		this.property = property;
		this.currentDate = currentDate;
		this.onSelect = onSelect;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('tp-date-picker-modal');

		// Header
		contentEl.createEl('h2', { text: `Select ${this.property.label}` });

		// Date input
		const inputContainer = contentEl.createDiv({ cls: 'tp-date-input-container' });

		const input = inputContainer.createEl('input', {
			type: 'date',
			cls: 'tp-date-input',
			value: this.currentDate || this.getTodayString()
		});

		// Auto-focus
		setTimeout(() => input.focus(), 50);

		// Quick presets
		const presetsContainer = contentEl.createDiv({ cls: 'tp-date-presets' });
		presetsContainer.createEl('h4', { text: 'Quick Presets' });

		const presets = [
			{ label: 'Today', days: 0 },
			{ label: 'Tomorrow', days: 1 },
			{ label: 'Next Week', days: 7 },
			{ label: 'Next Month', days: 30 }
		];

		for (const preset of presets) {
			const presetBtn = presetsContainer.createEl('button', {
				text: preset.label,
				cls: 'tp-date-preset-btn'
			});

			presetBtn.addEventListener('click', () => {
				const date = this.getDateString(preset.days);
				input.value = date;
			});
		}

		// Footer buttons
		const footer = contentEl.createDiv({ cls: 'modal-button-container' });

		// Clear button
		const clearBtn = footer.createEl('button', {
			text: 'Clear',
			cls: 'tp-clear-btn'
		});
		clearBtn.addEventListener('click', () => {
			this.onSelect('');
			this.close();
		});

		// Cancel button
		const cancelBtn = footer.createEl('button', { text: 'Cancel' });
		cancelBtn.addEventListener('click', () => this.close());

		// Select button
		const selectBtn = footer.createEl('button', {
			text: 'Select',
			cls: 'mod-cta'
		});
		selectBtn.addEventListener('click', () => {
			const date = input.value;
			if (date) {
				this.onSelect(this.formatDate(date));
			}
			this.close();
		});

		// Enter key to select
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				const date = input.value;
				if (date) {
					this.onSelect(this.formatDate(date));
				}
				this.close();
			} else if (e.key === 'Escape') {
				this.close();
			}
		});
	}

	private getTodayString(): string {
		const today = new Date();
		return today.toISOString().split('T')[0];
	}

	private getDateString(daysFromNow: number): string {
		const date = new Date();
		date.setDate(date.getDate() + daysFromNow);
		return date.toISOString().split('T')[0];
	}

	private formatDate(isoDate: string): string {
		const format = this.property.format || 'YYYY-MM-DD';

		if (format === 'YYYY-MM-DD') {
			return isoDate;
		} else if (format === 'MM/DD/YYYY') {
			const [year, month, day] = isoDate.split('-');
			return `${month}/${day}/${year}`;
		}

		return isoDate;
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}
