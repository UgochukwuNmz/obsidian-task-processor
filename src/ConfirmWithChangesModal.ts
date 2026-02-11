import { App, Modal } from 'obsidian';

interface ChangesSummary {
	count: number;
	preview: string; // e.g., "Title, +2 tags" or "Priority, effort"
}

interface ConfirmWithChangesModalConfig {
	title: string;
	message: string;
	actionLabel: string; // e.g., "Dismiss", "Defer", "Archive", "Delete", "Close"
	hasPendingChanges: boolean;
	changesSummary?: ChangesSummary;
	isDestructive?: boolean; // Apply red destructive styling (for delete)
	onSaveAndAction: () => void | Promise<void>;
	onDiscardAndAction: () => void | Promise<void>;
	onCancel: () => void;
}

/**
 * Reusable confirmation modal with visual hierarchy.
 *
 * Shows 2-option dialog when no pending changes:
 *   [Action] [Cancel]
 *
 * Shows 3-option dialog when pending changes exist:
 *   [Save + Action] [Discard] [Cancel]
 *
 * Visual hierarchy:
 * - Primary (Save + Action): Filled button, accent color, bold
 * - Secondary (Discard): Ghost button, muted
 * - Tertiary (Cancel): Ghost button, faintest
 */
export class ConfirmWithChangesModal extends Modal {
	private config: ConfirmWithChangesModalConfig;

	constructor(app: App, config: ConfirmWithChangesModalConfig) {
		super(app);
		this.config = config;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('tp-confirm-modal');

		// Title
		contentEl.createEl('h2', {
			text: this.config.title,
			cls: 'tp-confirm-title'
		});

		// Message
		const messageEl = contentEl.createDiv({ cls: 'tp-confirm-message' });
		messageEl.appendText(this.config.message);

		// Changes summary (if applicable)
		if (this.config.hasPendingChanges && this.config.changesSummary) {
			const changesEl = contentEl.createDiv({ cls: 'tp-confirm-changes' });
			changesEl.appendText(`Changed: ${this.config.changesSummary.preview}`);
		}

		// Button container
		const btnContainer = contentEl.createDiv({ cls: 'tp-confirm-buttons' });

		if (this.config.hasPendingChanges) {
			// 3-option layout: [Primary] [Secondary] [Tertiary]
			this.renderThreeOptionButtons(btnContainer);
		} else {
			// 2-option layout: [Action] [Cancel]
			this.renderTwoOptionButtons(btnContainer);
		}

		// Keyboard shortcuts
		this.setupKeyboardShortcuts();
	}

	private renderThreeOptionButtons(container: HTMLElement) {
		// Primary: Save + Action (always show "Save + " for clarity, even for destructive actions)
		const primaryLabel = `Save + ${this.config.actionLabel}`;

		const primaryBtn = container.createEl('button', {
			cls: this.config.isDestructive
				? 'tp-confirm-btn-primary tp-confirm-btn-destructive'
				: 'tp-confirm-btn-primary',
			text: primaryLabel
		});
		primaryBtn.addEventListener('click', async () => {
			try {
				await this.config.onSaveAndAction();
				this.close();
			} catch (error) {
				// Error already shown by onSaveAndAction
				// Keep modal open so user can try again or cancel
			}
		});

		// Add keyboard hint
		const primaryHint = primaryBtn.createDiv({ cls: 'tp-confirm-btn-hint' });
		primaryHint.appendText('↩');

		// Secondary: Discard
		const secondaryBtn = container.createEl('button', {
			cls: 'tp-confirm-btn-secondary',
			text: 'Discard'
		});
		secondaryBtn.addEventListener('click', () => {
			this.config.onDiscardAndAction();
			this.close();
		});

		// Add keyboard hint
		const secondaryHint = secondaryBtn.createSpan({ cls: 'tp-confirm-btn-hint-inline' });
		secondaryHint.appendText(' ⌘⌫');

		// Tertiary: Cancel
		const tertiaryBtn = container.createEl('button', {
			cls: 'tp-confirm-btn-tertiary',
			text: 'Cancel'
		});
		tertiaryBtn.addEventListener('click', () => {
			this.config.onCancel();
			this.close();
		});

		// Add keyboard hint
		const tertiaryHint = tertiaryBtn.createSpan({ cls: 'tp-confirm-btn-hint-inline' });
		tertiaryHint.appendText(' Esc');

		// Focus primary button
		primaryBtn.focus();
	}

	private renderTwoOptionButtons(container: HTMLElement) {
		// Primary: Action
		const primaryBtn = container.createEl('button', {
			cls: this.config.isDestructive
				? 'tp-confirm-btn-primary tp-confirm-btn-destructive'
				: 'tp-confirm-btn-primary',
			text: this.config.actionLabel
		});
		primaryBtn.addEventListener('click', () => {
			this.config.onDiscardAndAction(); // No changes, so just action
			this.close();
		});

		// Add keyboard hint
		const primaryHint = primaryBtn.createDiv({ cls: 'tp-confirm-btn-hint' });
		primaryHint.appendText('↩');

		// Secondary: Cancel
		const secondaryBtn = container.createEl('button', {
			cls: 'tp-confirm-btn-tertiary', // Use tertiary styling for cancel
			text: 'Cancel'
		});
		secondaryBtn.addEventListener('click', () => {
			this.config.onCancel();
			this.close();
		});

		// Add keyboard hint
		const secondaryHint = secondaryBtn.createSpan({ cls: 'tp-confirm-btn-hint-inline' });
		secondaryHint.appendText(' Esc');

		// Focus primary button
		primaryBtn.focus();
	}

	private setupKeyboardShortcuts() {
		this.scope.register([], 'Enter', async () => {
			try {
				if (this.config.hasPendingChanges) {
					await this.config.onSaveAndAction();
				} else {
					await this.config.onDiscardAndAction();
				}
				this.close();
			} catch (error) {
				// Error already shown, keep modal open
			}
			return false;
		});

		this.scope.register(['Mod'], 'Backspace', async () => {
			try {
				await this.config.onDiscardAndAction();
				this.close();
			} catch (error) {
				// Error already shown, keep modal open
			}
			return false;
		});

		this.scope.register([], 'Escape', () => {
			this.config.onCancel();
			this.close();
			return false;
		});
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}

/**
 * Helper function to generate changes summary from FrontmatterUpdates
 */
export function generateChangesSummary(changes: Record<string, any>): ChangesSummary {
	const keys = Object.keys(changes);
	const count = keys.length;

	if (count === 0) {
		return { count: 0, preview: '' };
	}

	// Format keys nicely
	const formattedKeys = keys.map(key => {
		// Convert snake_case to Title Case
		return key.split('_')
			.map(word => word.charAt(0).toUpperCase() + word.slice(1))
			.join(' ');
	});

	// Show first 3 items, truncate if more
	let preview: string;
	if (count <= 3) {
		preview = formattedKeys.join(', ');
	} else {
		preview = `${formattedKeys.slice(0, 3).join(', ')} +${count - 3} more`;
	}

	return { count, preview };
}
