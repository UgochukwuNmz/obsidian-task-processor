import { App, Modal, Notice, SuggestModal, TFile, KeymapEventHandler, MarkdownRenderer, Component } from 'obsidian';
import TaskProcessorPlugin from '../main';
import { StateMachine, ModalState } from './StateMachine';
import { WriteQueue, SyncConflictError } from './WriteQueue';
import {
	Task,
	TIMEFRAME_OPTIONS,
	EFFORT_OPTIONS,
	TimeframeValue,
	EffortValue,
	UndoEntry,
	TaskEditHistory,
	SessionStats,
	FrontmatterUpdates,
	PropertyDefinition,
	DatePropertyDefinition,
	MultiselectPropertyDefinition,
	isSelectProperty,
	UndoState,
} from './types';
import { DatePickerModal } from './DatePickerModal';
import { ConfirmWithChangesModal, generateChangesSummary } from './ConfirmWithChangesModal';

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Format a past date as natural language age
 * Matches the plan's age format specification
 */
function formatAge(dateString: string): string {
	try {
		const date = new Date(dateString);
		const now = new Date();
		const diffMs = now.getTime() - date.getTime();
		const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
		const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

		if (diffHours < 1) return 'Just now';
		if (diffHours < 24) return 'Today';
		if (diffDays === 1) return 'Yesterday';
		if (diffDays < 7) return `${diffDays} days ago`;
		if (diffDays === 7) return 'A week ago';
		if (diffDays < 14) return `${diffDays} days ago`;
		if (diffDays === 14) return '2 weeks ago';
		if (diffDays < 30) return 'About 3 weeks ago';
		if (diffDays < 60) return 'A month ago';
		if (diffDays < 365) {
			const months = Math.floor(diffDays / 30);
			return `${months} months ago`;
		}
		if (diffDays < 730) return 'A year ago';
		const years = Math.floor(diffDays / 365);
		return `${years} years ago`;
	} catch {
		return dateString;
	}
}

/**
 * Format a due date relative to now
 * Returns "Due in Xd" for future, "Overdue Xd" for past (sentence case, no colon)
 */
function formatDueDate(dateString: string): { text: string; isOverdue: boolean } {
	try {
		const date = new Date(dateString);
		const now = new Date();
		// Reset to start of day for accurate day calculation
		date.setHours(0, 0, 0, 0);
		now.setHours(0, 0, 0, 0);

		const diffMs = date.getTime() - now.getTime();
		const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

		if (diffDays === 0) return { text: 'Due today', isOverdue: false };
		if (diffDays === 1) return { text: 'Due tomorrow', isOverdue: false };
		if (diffDays > 1) return { text: `Due in ${diffDays}d`, isOverdue: false };
		if (diffDays === -1) return { text: 'Overdue 1d', isOverdue: true };
		return { text: `Overdue ${Math.abs(diffDays)}d`, isOverdue: true };
	} catch {
		return { text: dateString, isOverdue: false };
	}
}

// Keep for backward compatibility with other parts of the code
function formatRelativeDate(dateString: string): string {
	return formatAge(dateString);
}

export class ProcessorModal extends Modal {
	private plugin: TaskProcessorPlugin;
	private writeQueue: WriteQueue;
	private stateMachine: StateMachine;
	private undoStack: UndoEntry[] = [];
	private taskEditHistory: Map<string, TaskEditHistory> = new Map();
	private sessionStats: SessionStats;
	private unsubscribe: (() => void) | null = null;
	private showSourceInput: boolean = false;
	private previewExpanded: boolean = false;
	private titleEditMode: boolean = false; // Track inline title editing
	private _isSavingTitle: boolean = false; // Prevent blur during async title save
	private sourceInputEl: HTMLInputElement | null = null;
	// Fix memory leak: store unsubscribe functions instead of guard booleans
	private keyboardUnsubscribers: KeymapEventHandler[] = [];
	private onboardingUnsubscribers: KeymapEventHandler[] = [];
	private syncConflictUnsubscribers: KeymapEventHandler[] = [];
	private helpUnsubscribers: KeymapEventHandler[] = [];
	private liveRegion: HTMLElement | null = null;
	private previousActiveElement: HTMLElement | null = null;
	private lastRenderedTaskIndex: number = -1;
	private escapeListener: ((e: KeyboardEvent) => void) | null = null; // Store DOM listener for cleanup
	private autoAdvanceTimeout: number | null = null; // Debounce for auto-advance

	// Undo state management
	private undoState: UndoState | null = null;
	private undoTimeout: number | null = null;
	private _restoringUndo: boolean = false; // Flag to prevent clearUndo during undo restoration

	constructor(app: App, plugin: TaskProcessorPlugin, writeQueue: WriteQueue) {
		super(app);
		this.plugin = plugin;
		this.writeQueue = writeQueue;
		this.stateMachine = new StateMachine();
		this.sessionStats = {
			startTime: Date.now(),
			tasksProcessed: 0,
			tasksDismissed: 0,
			propertyChanges: [],
		};
	}

	// ============================================================================
	// Property Query Helpers
	// ============================================================================

	/**
	 * Get property definition by ID
	 */
	private getPropertyDefinition(id: string): PropertyDefinition | undefined {
		return this.plugin.settings.propertyDefinitions.find(p => p.id === id);
	}

	/**
	 * Get all visible property definitions
	 */
	private getVisiblePropertyDefinitions(): PropertyDefinition[] {
		return this.plugin.settings.propertyDefinitions.filter(p => p.visible);
	}

	/**
	 * Get all select/multiselect property definitions
	 */
	private getSelectPropertyDefinitions(): PropertyDefinition[] {
		return this.plugin.settings.propertyDefinitions.filter(
			p => p.type === 'select' || p.type === 'multiselect'
		);
	}

	/**
	 * Get all required property definitions
	 */
	private getRequiredPropertyDefinitions(): PropertyDefinition[] {
		return this.plugin.settings.propertyDefinitions.filter(p => p.required);
	}


	async onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass('task-processor-modal');
		contentEl.addClass('task-processor-content');

		// Save previous focus for restoration on close
		this.previousActiveElement = document.activeElement as HTMLElement;

		// Load persisted undo history
		this.undoStack = await this.plugin.loadUndoHistory();

		// Add ARIA attributes for accessibility
		this.modalEl.setAttribute('role', 'dialog');
		this.modalEl.setAttribute('aria-modal', 'true');
		this.modalEl.setAttribute('aria-labelledby', 'tp-modal-title');

		// Create live region for screen reader announcements
		this.liveRegion = contentEl.createEl('div', {
			cls: 'tp-live-region',
			attr: {
				'role': 'status',
				'aria-live': 'polite',
				'aria-atomic': 'true'
			}
		});
		// Hide visually but keep accessible to screen readers
		this.liveRegion.style.position = 'absolute';
		this.liveRegion.style.left = '-10000px';
		this.liveRegion.style.width = '1px';
		this.liveRegion.style.height = '1px';
		this.liveRegion.style.overflow = 'hidden';

		// Subscribe to state changes
		this.unsubscribe = this.stateMachine.subscribe(() => {
			this.render();
		});

		// CRITICAL: Intercept Escape key at DOM level (capture phase)
		// This executes BEFORE Obsidian's Modal.close() handler
		this.escapeListener = (evt: KeyboardEvent) => {
			const state = this.stateMachine.getState();
			if (evt.key === 'Escape') {
				if (this.titleEditMode) {
					// Exit title edit mode, don't close modal
					evt.preventDefault();
					evt.stopPropagation();
					evt.stopImmediatePropagation();

					// Defer state change so scope handlers see titleEditMode = true
					setTimeout(() => {
						this.titleEditMode = false;
						this.render();
					}, 0);
				} else if (state.type === 'SHOWING_HELP') {
					// Prevent default browser behavior
					evt.preventDefault();
					// Stop event from propagating to Modal's internal handler
					evt.stopPropagation();
					// Handle help close via state machine
					this.stateMachine.send({ type: 'HIDE_HELP' });
				} else if (state.type === 'SEARCHING') {
					// Same pattern for search - close search, not the modal
					evt.preventDefault();
					evt.stopPropagation();
					this.stateMachine.send({ type: 'CLOSE_SEARCH' });
				}
			}
		};
		this.modalEl.addEventListener('keydown', this.escapeListener, { capture: true }); // CRITICAL: capture phase for highest priority

		// Load tasks
		await this.loadTasks();

		// Render initial state
		this.render();
	}

	onClose() {
		// Clean up state machine subscription
		if (this.unsubscribe) {
			this.unsubscribe();
		}

		// Clean up DOM Escape listener
		if (this.escapeListener) {
			this.modalEl.removeEventListener('keydown', this.escapeListener, { capture: true });
			this.escapeListener = null;
		}

		// Fix memory leak: properly clean up all keyboard handlers
		this.clearKeyboardHandlers();
		this.clearOnboardingHandlers();
		this.clearSyncConflictHandlers();
		this.clearHelpKeyboardHandler();

		// Clear per-task edit history to prevent memory leak
		this.taskEditHistory.clear();

		// Clear auto-advance timeout to prevent orphaned callbacks
		if (this.autoAdvanceTimeout !== null) {
			window.clearTimeout(this.autoAdvanceTimeout);
			this.autoAdvanceTimeout = null;
		}

		// CRITICAL: Clear undo timeout to prevent memory leak
		if (this.undoTimeout !== null) {
			window.clearTimeout(this.undoTimeout);
			this.undoTimeout = null;
		}

		// Clear undo state to prevent stale references
		this.undoState = null;

		// Reset title edit state
		this.titleEditMode = false;
		this._isSavingTitle = false;

		this.liveRegion = null;
		this.contentEl.empty();

		// Restore focus to previous element
		if (this.previousActiveElement && this.previousActiveElement.focus) {
			try {
				this.previousActiveElement.focus();
			} catch (e) {
				// Element may no longer be in DOM
			}
		}
	}

	override close(): void {
		const state = this.stateMachine.getState();

		// Guard: if in title edit mode, exit edit mode instead of closing modal
		if (this.titleEditMode) {
			this.titleEditMode = false;
			this._isSavingTitle = false; // Reset save guard
			this.render();
			return; // Don't close the modal
		}

		// Guard: if help is showing, hide help instead of closing modal
		if (state.type === 'SHOWING_HELP') {
			this.stateMachine.send({ type: 'HIDE_HELP' });
			return; // Don't close the modal
		}

		// Guard: if search is showing, close search instead of closing modal
		if (state.type === 'SEARCHING') {
			this.stateMachine.send({ type: 'CLOSE_SEARCH' });
			return; // Don't close the modal
		}

		// Guard: if there are unsaved changes, confirm before closing
		if (state.type === 'PROCESSING') {
			const pendingChanges = this.stateMachine.getPendingChanges();
			if (Object.keys(pendingChanges).length > 0) {
				new ConfirmWithChangesModal(this.app, {
					title: 'Discard Changes?',
					message: 'You have unsaved changes. Exit anyway?',
					actionLabel: 'Exit Anyway',
					hasPendingChanges: false,
					onSaveAndAction: () => super.close(),
					onDiscardAndAction: () => super.close(),
					onCancel: () => {}
				}).open();
				return; // Don't close the modal yet
			}
		}

		// Otherwise, proceed with normal close
		super.close();
	}

	// ============================================================================
	// Handler Cleanup Methods
	// ============================================================================

	private clearKeyboardHandlers() {
		for (const handler of this.keyboardUnsubscribers) {
			try { this.scope.unregister(handler); } catch (e) { /* ignore */ }
		}
		this.keyboardUnsubscribers = [];
	}

	private clearOnboardingHandlers() {
		for (const handler of this.onboardingUnsubscribers) {
			try { this.scope.unregister(handler); } catch (e) { /* ignore */ }
		}
		this.onboardingUnsubscribers = [];
	}

	private clearSyncConflictHandlers() {
		for (const handler of this.syncConflictUnsubscribers) {
			try { this.scope.unregister(handler); } catch (e) { /* ignore */ }
		}
		this.syncConflictUnsubscribers = [];
	}

	private setupHelpKeyboardHandler(): void {
		this.clearHelpKeyboardHandler();

		// Register catch-all handler for all keys EXCEPT Escape
		// Escape is handled by DOM event listener in onOpen()
		const catchAllHandler = this.scope.register(null, null, (evt: KeyboardEvent) => {
			// Don't close on modifier keys alone
			if (['Shift', 'Control', 'Alt', 'Meta'].includes(evt.key)) {
				return false;
			}

			// Escape is handled by DOM listener, not here
			if (evt.key === 'Escape') {
				return false;
			}

			this.stateMachine.send({ type: 'HIDE_HELP' });
			return false; // Prevent default and stop propagation
		});

		// Store handler for cleanup
		this.helpUnsubscribers.push(catchAllHandler);
	}

	private clearHelpKeyboardHandler(): void {
		if (this.helpUnsubscribers) {
			for (const handler of this.helpUnsubscribers) {
				try { this.scope.unregister(handler); } catch (e) { /* ignore */ }
			}
			this.helpUnsubscribers = [];
		}
	}

	// ============================================================================
	// Screen Reader Announcements
	// ============================================================================

	private announce(message: string): void {
		if (!this.liveRegion) return;

		// Clear first to ensure screen reader announces again
		this.liveRegion.textContent = '';

		// Delay to let screen reader catch up
		setTimeout(() => {
			if (this.liveRegion) {
				this.liveRegion.textContent = message;
			}
		}, 300);
	}

	private async loadTasks() {
		try {
			const tasks = await this.plugin.getInboxTasks();
			if (tasks.length === 0) {
				this.stateMachine.send({ type: 'NO_TASKS' });
			} else {
				this.stateMachine.send({ type: 'TASKS_LOADED', tasks });
			}
		} catch (error) {
			this.stateMachine.send({ type: 'LOAD_ERROR', error: error as Error });
		}
	}

	private render() {
		const { contentEl } = this;
		contentEl.empty();

		const state = this.stateMachine.getState();

		switch (state.type) {
			case 'INITIALIZING':
				this.renderLoading();
				break;
			case 'ONBOARDING':
				this.renderOnboarding();
				break;
			case 'PROCESSING':
				// CRITICAL: Clear any lingering help handlers before setting up processing handlers
				this.clearHelpKeyboardHandler();
				// CRITICAL: Also clear sync conflict handlers to prevent memory leak
				this.clearSyncConflictHandlers();
				this.renderProcessing(state);
				break;
			case 'EMPTY_INBOX':
				this.renderEmptyInbox();
				break;
			case 'COMPLETE':
				this.renderComplete();
				break;
			case 'ERROR':
				this.renderError(state);
				break;
			case 'SYNC_CONFLICT':
				this.renderSyncConflict(state);
				break;
			case 'SHOWING_HELP':
				// CRITICAL: Clear main keyboard handlers to prevent conflicts
			// Main handlers registered via scope.register() have higher priority than DOM events
			// and will block the help handler from receiving key events
			this.clearKeyboardHandlers();
			this.renderHelp(state.previousState);
				break;
			case 'CONFIRMING_BATCH':
				this.renderBatchConfirm(state);
				break;
			case 'SEARCHING':
				this.clearKeyboardHandlers();
				this.renderSearch(state);
				break;
			default:
				this.renderLoading();
		}
	}

	// ============================================================================
	// Render Methods
	// ============================================================================

	private renderLoading() {
		const { contentEl } = this;
		contentEl.createEl('div', { cls: 'tp-loading', text: 'Loading tasks...' });
	}

	private renderOnboarding() {
		const { contentEl } = this;

		// Check if already completed onboarding
		if (this.plugin.settings.hasCompletedOnboarding) {
			this.stateMachine.send({
				type: 'SKIP_ONBOARDING',
			});
			return;
		}

		const container = contentEl.createEl('div', { cls: 'tp-onboarding' });

		container.createEl('h2', { text: 'Welcome to Task Processor' });

		const intro = container.createEl('div', { cls: 'tp-onboarding-intro' });
		intro.createEl('p', {
			text: 'Process your inbox tasks quickly with keyboard shortcuts.',
			cls: 'tp-onboarding-tagline'
		});

		const quickStart = container.createEl('div', { cls: 'tp-quick-start' });
		quickStart.createEl('h3', { text: 'How It Works' });

		const steps = quickStart.createEl('ol', { cls: 'tp-onboarding-steps' });
		steps.createEl('li', { text: 'Tasks missing required properties appear in your inbox' });
		steps.createEl('li', { text: 'Use single-key shortcuts to quickly assign properties' });
		steps.createEl('li', { text: 'Press Enter to save and move to the next task' });
		steps.createEl('li', { text: 'Press ? anytime to see all keyboard shortcuts' });

		// Key shortcuts preview
		const shortcuts = container.createEl('div', { cls: 'tp-shortcuts-preview' });
		shortcuts.createEl('h3', { text: 'Quick Reference' });

		const shortcutGrid = shortcuts.createEl('div', { cls: 'tp-shortcut-grid' });

		const shortcutExamples = [
			{ key: 'A/S/L/X', label: 'Timeframe' },
			{ key: 'T/I/F/D', label: 'Effort Level' },
			{ key: 'P', label: 'Select Project' },
			{ key: 'Enter', label: 'Save & Next' },
			{ key: 'Tab', label: 'Defer/Dismiss' },
			{ key: 'Cmd+Z', label: 'Undo' },
			{ key: 'Cmd+Shift+Z', label: 'Redo' },
		];

		for (const example of shortcutExamples) {
			const item = shortcutGrid.createEl('div', { cls: 'tp-shortcut-item' });
			item.createEl('kbd', { text: example.key, cls: 'tp-shortcut-key-preview' });
			item.createEl('span', { text: example.label, cls: 'tp-shortcut-label' });
		}

		const startButton = container.createEl('button', {
			cls: 'tp-start-button',
			text: 'Start Processing',
		});
		startButton.addEventListener('click', () => this.completeOnboarding());

		// Keyboard handler for quick start (use array to prevent duplicates)
		if (this.onboardingUnsubscribers.length === 0) {
			const unsub = this.scope.register([], 'Enter', () => {
				this.completeOnboarding();
				return false;
			});
			if (unsub) this.onboardingUnsubscribers.push(unsub);
		}
	}

	private async completeOnboarding() {
		this.plugin.settings.hasCompletedOnboarding = true;
		await this.plugin.saveSettings();
		this.stateMachine.send({ type: 'COMPLETE_ONBOARDING' });
	}

	private renderProcessing(state: ModalState & { type: 'PROCESSING' }) {
		const { contentEl } = this;
		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		// Reset ephemeral state on task change
		if (this.lastRenderedTaskIndex !== state.currentIndex) {
			this.showSourceInput = false;
			this.previewExpanded = false;
			this.sourceInputEl = null;
			this.lastRenderedTaskIndex = state.currentIndex;
		}

		const container = contentEl.createEl('div', { cls: 'tp-processing' });

		// Header with progress
		this.renderHeader(container, state);

		// Task info
		this.renderTaskInfo(container, task);

		// Preview panel (toggle with M key)
		if (this.previewExpanded) {
			this.renderPreview(container, task);
		}

		// Property grid
		this.renderPropertyGrid(container, state, task);

		// Footer with navigation
		this.renderFooter(container);

		// Set up keyboard handlers
		this.setupKeyboardHandlers(state);
	}

	private renderHeader(container: HTMLElement, _state: ModalState & { type: 'PROCESSING' }) {
		const header = container.createEl('div', { cls: 'tp-header' });

		const progress = this.stateMachine.getProgress();
		const pendingChanges = this.stateMachine.getPendingChanges();
		const hasPending = Object.keys(pendingChanges).length > 0;

		// Decision-based progress: remaining = tasks.length - tasksProcessed
		const tasksRemaining = this.stateMachine.getTasks().length - this.sessionStats.tasksProcessed;
		const saved = this.sessionStats.tasksProcessed;
		const dismissed = this.sessionStats.tasksDismissed;

		// Build progress text: "X saved • Y remaining" or "Y remaining" if nothing saved yet
		let progressText = saved > 0 ? `${saved} saved` : '';
		if (dismissed > 0) {
			progressText += progressText ? ` • ${dismissed} dismissed` : `${dismissed} dismissed`;
		}
		progressText += progressText ? ` • ${tasksRemaining} remaining` : `${tasksRemaining} remaining`;
		if (hasPending) {
			progressText += ' • Unsaved changes';
		}

		const progressContainer = header.createEl('span', {
			cls: `tp-progress-text ${hasPending ? 'tp-has-pending' : ''}`,
			attr: { id: 'tp-modal-title' }
		});
		progressContainer.appendText(progressText);

		// Add undo hint inline if available (appears after progress text)
		if (this.undoState) {
			progressContainer.appendText(' · ');
			progressContainer.createEl('span', {
				cls: 'tp-undo-hint',
				text: '⌘Z undo'
			});
		}

		// Add visible help button
		const helpBtn = header.createEl('button', {
			cls: 'tp-help-btn',
			text: '?',
			attr: { 'aria-label': 'Show help (press ?)' }
		});
		helpBtn.addEventListener('click', () => {
			this.stateMachine.send({ type: 'SHOW_HELP' });
		});

		// Progress bar (simplified - no milestones)
		const progressBarContainer = container.createEl('div', { cls: 'tp-progress-bar-container' });
		const progressBarTrack = progressBarContainer.createEl('div', { cls: 'tp-progress-bar-track' });

		// Decision-based progress percentage
		// originalTotal = current array length + dismissed (since dismissed tasks were removed)
		const originalTotal = this.stateMachine.getTasks().length + dismissed;
		const percentage = originalTotal > 0 ? Math.round(((saved + dismissed) / originalTotal) * 100) : 0;

		// Determine progress thresholds for visual effects
		const isHalfway = percentage >= 50;
		const isHeatingUp = percentage >= 75;
		const isNearComplete = percentage >= 90;

		const progressFill = progressBarTrack.createEl('div', {
			cls: `tp-progress-fill ${isHalfway ? 'tp-halfway' : ''} ${isHeatingUp ? 'tp-heating-up' : ''} ${isNearComplete ? 'tp-near-complete' : ''}`,
		});

		// Ensure minimum width at 0% so bar doesn't look like a bug
		const displayWidth = Math.max(percentage, 2);
		progressFill.style.width = `${displayWidth}%`;
	}

	private renderTaskInfo(container: HTMLElement, task: Task) {
		const taskInfo = container.createEl('div', { cls: 'tp-task-info' });

		const titleContainer = taskInfo.createEl('div', { cls: 'tp-task-title-container' });

		// Show deferred badge if task has been deferred
		if (this.stateMachine.isCurrentTaskDeferred()) {
			titleContainer.createEl('span', {
				cls: 'tp-deferred-badge',
				text: 'DEFERRED',
				attr: {
					'aria-label': 'This task was deferred earlier. Press Tab again to dismiss it.'
				}
			});
		}

		// Title editing mode: show input field instead of static title
		if (this.titleEditMode) {
			const titleInput = titleContainer.createEl('input', {
				cls: 'tp-title-input',
				attr: {
					type: 'text',
					value: task.title,
					placeholder: 'Enter new title...'
				}
			});

			// Focus and place cursor at end
			setTimeout(() => {
				titleInput.focus();
				titleInput.setSelectionRange(titleInput.value.length, titleInput.value.length);
			}, 0);

			// Block ALL keyboard shortcuts while typing in title input (capture phase)
			titleInput.addEventListener('keydown', (e) => {
				// Let Enter and Escape through to their specific handlers
				if (e.key === 'Enter' || e.key === 'Escape') return;

				// Prevent Tab from moving focus (do nothing instead)
				if (e.key === 'Tab') {
					e.preventDefault();
				}

				// For all other keys, stop event from reaching scope handlers
				e.stopPropagation();
				e.stopImmediatePropagation();
			}, { capture: true });

			// Handle Enter/Escape
			titleInput.addEventListener('keydown', async (e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					e.stopPropagation();
					e.stopImmediatePropagation();

					const newTitle = titleInput.value.trim();
					if (newTitle && newTitle !== task.title) {
						// Guard: prevent blur from triggering during async save
						this._isSavingTitle = true;
						try {
							await this.renameTask(task, newTitle);
						} finally {
							this._isSavingTitle = false;
						}
					}

					this.titleEditMode = false;
					this.render();
				} else if (e.key === 'Escape') {
					e.preventDefault();
					e.stopPropagation();
					e.stopImmediatePropagation();

					// Defer state change so scope handlers see titleEditMode = true
					// This prevents the modal from closing
					setTimeout(() => {
						this.titleEditMode = false;
						this.render();
					}, 0);
				}
			});

			// Handle blur (clicking outside)
			titleInput.addEventListener('blur', () => {
				// Guard: don't exit if we're in the middle of saving
				if (this._isSavingTitle) return;

				// Guard: don't re-render if already exiting
				if (!this.titleEditMode) return;

				this.titleEditMode = false;
				this.render();
			});
		} else {
			// Normal mode: show static title with hover edit icon
			const titleEl = titleContainer.createEl('span', { cls: 'tp-task-title', text: task.title });

			// Edit icon - appears on hover, triggers edit mode
			const editIcon = titleContainer.createEl('span', {
				cls: 'tp-title-edit-icon',
				attr: {
					'aria-label': 'Edit title (R)',
					'role': 'button',
					'tabindex': '0'
				}
			});
			// Pencil SVG icon
			editIcon.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>`;

			// Click edit icon to enter edit mode
			editIcon.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				this.titleEditMode = true;
				this.render();
			});

			// Keyboard support for edit icon
			editIcon.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					e.stopPropagation();
					this.titleEditMode = true;
					this.render();
				}
			});

			// Cmd/Ctrl+Click on title to open in editor
			titleEl.addEventListener('click', (e) => {
				if (e.metaKey || e.ctrlKey) {
					e.preventDefault();
					this.openTaskInEditor();
				}
			});

			// Accessibility
			titleContainer.setAttribute('aria-label', `R to edit • Cmd+Click to open`);
		}

		// Render universal context metadata (age, due date, tags)
		const meta = taskInfo.createEl('div', { cls: 'tp-task-meta' });
		const settings = this.plugin.settings;

		// 1. Age (from date_created)
		const dateCreated = task.properties.date_created;
		if (dateCreated) {
			const ageBadge = meta.createEl('span', { cls: 'tp-meta-badge' });
			ageBadge.setText(`Created ${formatAge(dateCreated)}`);
		}

		// 2. Due date - check user's preferred key first, then auto-detect from common keys
		const preferredKey = settings.dueDateKey as string | undefined;
		const autoDetectKeys = ['date_due', 'due_date', 'due', 'deadline'];

		let dueDate: string | undefined;

		// If user explicitly set a preferred key, check it first
		if (preferredKey && preferredKey.trim() !== '') {
			dueDate = (task.properties as any)[preferredKey];
		}

		// If not found (or no preferred key), auto-detect from common keys
		if (!dueDate) {
			for (const key of autoDetectKeys) {
				const value = (task.properties as any)[key];
				if (value) {
					dueDate = value;
					break;
				}
			}
		}

		if (dueDate) {
			const { text, isOverdue } = formatDueDate(dueDate);
			const dueBadge = meta.createEl('span', {
				cls: `tp-meta-badge ${isOverdue ? 'tp-meta-badge-warning' : ''}`
			});
			dueBadge.setText(text);
		}

		// 3. Tags (excluding hidden tags from settings)
		const tags = task.properties.tags;
		const hiddenTags = (settings.hiddenTags as string[] | undefined) || [];
		if (tags && Array.isArray(tags)) {
			for (const tag of tags) {
				// Normalize tag (remove # if present)
				const normalizedTag = tag.startsWith('#') ? tag : `#${tag}`;
				const tagWithoutHash = tag.startsWith('#') ? tag.slice(1) : tag;

				// Skip hidden tags
				if (hiddenTags.some((h: string) => {
					const hiddenNormalized = h.startsWith('#') ? h.slice(1) : h;
					return hiddenNormalized.toLowerCase() === tagWithoutHash.toLowerCase();
				})) {
					continue;
				}

				const tagBadge = meta.createEl('span', { cls: 'tp-meta-badge tp-meta-badge-tag' });
				tagBadge.setText(normalizedTag);
			}
		}
	}

	private async renderPreview(container: HTMLElement, task: Task) {
		const preview = container.createEl('div', { cls: 'tp-preview-section' });

		try {
			const content = await this.app.vault.read(task.file);

			// Find end of frontmatter (second ---)
			const firstDelimiter = content.indexOf('---');
			if (firstDelimiter === -1) {
				preview.createEl('p', { text: 'No content to preview', cls: 'tp-preview-empty' });
				return;
			}

			const secondDelimiter = content.indexOf('---', firstDelimiter + 3);
			if (secondDelimiter === -1) {
				preview.createEl('p', { text: 'No content to preview', cls: 'tp-preview-empty' });
				return;
			}

			const body = content.substring(secondDelimiter + 3).trim();

			if (!body) {
				preview.createEl('p', { text: 'No content to preview', cls: 'tp-preview-empty' });
				return;
			}

			// Render markdown content
			await MarkdownRenderer.render(this.app, body, preview, task.file.path, this as unknown as Component);
		} catch (error) {
			preview.createEl('p', { text: 'Failed to load preview', cls: 'tp-preview-error' });
		}
	}

	private renderPropertyGrid(
		container: HTMLElement,
		state: ModalState & { type: 'PROCESSING' },
		task: Task
	) {
		const grid = container.createEl('div', { cls: 'tp-property-grid' });
		const pendingChanges = this.stateMachine.getPendingChanges();

		const visibleProps = this.getVisiblePropertyDefinitions();
		for (const propDef of visibleProps) {
			if (propDef.type === 'select' || propDef.type === 'multiselect') {
				this.renderSelectPropertyRow(grid, propDef, pendingChanges, task);
			} else if (propDef.type === 'text') {
				this.renderTextPropertyRow(grid, propDef, pendingChanges, task);
			} else if (propDef.type === 'date') {
				this.renderDatePropertyRow(grid, propDef, pendingChanges, task);
			}
		}
	}

	/**
	 * Render a select/multiselect property row
	 */
	private renderSelectPropertyRow(
		container: HTMLElement,
		propDef: PropertyDefinition,
		pendingChanges: FrontmatterUpdates,
		task: Task
	) {
		if (propDef.type !== 'select' && propDef.type !== 'multiselect') return;

		const row = container.createEl('div', { cls: 'tp-property-row' });
		row.createEl('span', {
			cls: 'tp-property-label',
			text: propDef.label.toUpperCase()
		});

		const options = row.createEl('div', { cls: 'tp-property-options' });

		for (const option of propDef.options) {
			// Determine effective value: pending change takes precedence
			const effectiveValue = (propDef.frontmatterKey in pendingChanges)
				? pendingChanges[propDef.frontmatterKey]
				: (task.properties as any)[propDef.frontmatterKey];

			// For multiselect, check if value is in array
			let isSelected = false;
			if (propDef.type === 'multiselect') {
				const values = Array.isArray(effectiveValue) ? effectiveValue : [];
				isSelected = values.includes(option.value);
			} else {
				// For select, direct comparison (empty string means cleared)
				isSelected = effectiveValue && effectiveValue === option.value;
			}

			const optionEl = options.createEl('span', {
				cls: `tp-option ${isSelected ? 'tp-option-selected' : ''}`,
				attr: {
					'data-value': option.value,
					'title': option.description || option.label, // Visual tooltip on hover
				}
			});

			// Accessibility attributes
			optionEl.setAttribute('role', 'button');
			optionEl.setAttribute('aria-label', option.description || option.label);
			optionEl.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
			optionEl.setAttribute('tabindex', '0');

			optionEl.createEl('span', { cls: 'tp-option-key', text: `(${option.shortcutKey})` });
			optionEl.createEl('span', { cls: 'tp-option-label', text: option.label });

			// Add click handler
			optionEl.addEventListener('click', () => {
				this.handlePropertyAssign(propDef.frontmatterKey, option.value);
			});

			// Add keyboard handler for accessibility
			optionEl.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					this.handlePropertyAssign(propDef.frontmatterKey, option.value);
				}
			});

			optionEl.style.cursor = 'pointer';
		}
	}

	/**
	 * Render a text property row - for project and source
	 */
	private renderTextPropertyRow(
		container: HTMLElement,
		propDef: PropertyDefinition,
		pendingChanges: FrontmatterUpdates,
		task: Task
	) {
		if (propDef.type !== 'text') return;

		const row = container.createEl('div', { cls: 'tp-property-row' });
		row.createEl('span', {
			cls: 'tp-property-label',
			text: propDef.label.toUpperCase()
		});

		// Special handling for 'projects' (array) vs other text properties (string)
		if (propDef.frontmatterKey === 'projects') {
			// Project selector
			const projectDisplay = row.createEl('div', { cls: 'tp-project-display' });
			projectDisplay.createEl('span', { cls: 'tp-option-key', text: `(${propDef.shortcutKey})` });

			const rawProject = pendingChanges.projects?.[0] ||
				task.properties.projects?.[0] ||
				'';
			// Strip [[brackets]] from project display for cleaner appearance
			const currentProject = rawProject
				? rawProject.replace(/\[\[|\]\]/g, '')
				: 'Press to select...';

			projectDisplay.createEl('span', {
				cls: 'tp-project-value',
				text: currentProject,
			});

			projectDisplay.setAttribute('role', 'button');
			projectDisplay.setAttribute('aria-label', `Select project (press ${propDef.shortcutKey})`);
			projectDisplay.setAttribute('tabindex', '0');

			projectDisplay.addEventListener('click', () => {
				this.openProjectSelector();
			});

			projectDisplay.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					this.openProjectSelector();
				}
			});

			projectDisplay.style.cursor = 'pointer';
		} else if (propDef.frontmatterKey === 'source') {
			// Source URL input (existing implementation)
			this.renderSourceInput(row, propDef, pendingChanges, task);
		} else {
			// Generic text property (not yet implemented - Phase 6)
			const placeholder = propDef.placeholder || 'Enter value...';
			row.createEl('span', {
				cls: 'tp-text-placeholder',
				text: `(${propDef.shortcutKey}) ${placeholder}`
			});
		}
	}

	/**
	 * Render source URL input (extracted from renderSourceRow for reuse)
	 */
	private renderSourceInput(
		row: HTMLElement,
		propDef: PropertyDefinition,
		pendingChanges: FrontmatterUpdates,
		task: Task
	) {
		// Type narrowing for text properties
		if (propDef.type !== 'text') return;

		const currentSource = pendingChanges.source ?? task.properties.source ?? '';

		if (this.showSourceInput) {
			// Show input field
			const inputContainer = row.createEl('div', { cls: 'tp-source-input-container' });

			const input = inputContainer.createEl('input', {
				cls: 'tp-source-input',
				type: 'text',
				placeholder: propDef.placeholder || 'Paste URL here...',
				value: currentSource,
			});
			this.sourceInputEl = input;

			// Focus the input after render
			setTimeout(() => input.focus(), 0);

			// Handle Enter to save
			input.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					e.stopPropagation();
					this.saveSourceUrl(input.value);
				} else if (e.key === 'Escape') {
					e.preventDefault();
					e.stopPropagation();
					this.cancelSourceInput();
				}
			});

			const saveBtn = inputContainer.createEl('button', {
				cls: 'tp-source-save-btn',
				text: 'Save',
			});

			saveBtn.addEventListener('click', () => {
				this.saveSourceUrl(input.value);
			});

			const cancelBtn = inputContainer.createEl('button', {
				cls: 'tp-source-cancel-btn',
				text: 'Cancel',
			});

			cancelBtn.addEventListener('click', () => {
				this.cancelSourceInput();
			});
		} else {
			// Show display with click-to-edit
			const sourceDisplay = row.createEl('div', { cls: 'tp-source-display' });
			sourceDisplay.createEl('span', {
				cls: 'tp-option-key',
				text: `(${propDef.shortcutKey})`
			});

			const displayText = currentSource || 'Click to add source URL...';
			sourceDisplay.createEl('span', {
				cls: currentSource ? 'tp-source-value' : 'tp-source-placeholder',
				text: displayText,
			});

			sourceDisplay.setAttribute('role', 'button');
			sourceDisplay.setAttribute('aria-label', `Add source URL (press ${propDef.shortcutKey})`);
			sourceDisplay.setAttribute('tabindex', '0');

			sourceDisplay.addEventListener('click', () => {
				this.showSourceInput = true;
				this.render();
			});

			sourceDisplay.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					this.showSourceInput = true;
					this.render();
				}
			});

			sourceDisplay.style.cursor = 'pointer';
		}
	}

	/**
	 * Render a date property row
	 */
	private renderDatePropertyRow(
		container: HTMLElement,
		propDef: PropertyDefinition,
		pendingChanges: FrontmatterUpdates,
		task: Task
	) {
		if (propDef.type !== 'date') return;

		const row = container.createEl('div', { cls: 'tp-property-row' });
		row.createEl('span', {
			cls: 'tp-property-label',
			text: propDef.label.toUpperCase()
		});

		// Get current value
		const effectiveValue = propDef.frontmatterKey in pendingChanges
			? pendingChanges[propDef.frontmatterKey]
			: (task.properties as any)[propDef.frontmatterKey];

		// Display container (clickable)
		const display = row.createEl('div', {
			cls: 'tp-date-display',
			attr: {
				role: 'button',
				tabindex: '0',
				'aria-label': `${propDef.label}: ${effectiveValue || 'not set'}. Press ${propDef.shortcutKey} or click to select date.`
			}
		});

		if (effectiveValue) {
			display.createEl('span', {
				cls: 'tp-date-value',
				text: effectiveValue
			});

			// Clear button
			const clearBtn = display.createEl('button', {
				cls: 'tp-date-clear-btn',
				text: '✕'
			});
			clearBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.stateMachine.send({
					type: 'ASSIGN_PROPERTY',
					property: propDef.frontmatterKey,
					value: ''
				});
			});
		} else {
			display.createEl('span', {
				cls: 'tp-date-placeholder',
				text: `(${propDef.shortcutKey}) Click to select date`
			});
		}

		// Click handler to open date picker
		const openDatePicker = () => {
			new DatePickerModal(
				this.app,
				propDef as DatePropertyDefinition,
				effectiveValue || '',
				(date) => {
					this.stateMachine.send({
						type: 'ASSIGN_PROPERTY',
						property: propDef.frontmatterKey,
						value: date
					});
				}
			).open();
		};

		display.addEventListener('click', openDatePicker);
		display.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				openDatePicker();
			}
		});
	}

	private renderFooter(container: HTMLElement) {
		const footer = container.createEl('div', { cls: 'tp-footer' });

		const shortcuts = [
			{ key: 'Enter', label: 'Save' },
			{ key: 'Tab', label: 'Defer/Dismiss' },
			{ key: 'Space', label: 'Preview' },
			{ key: 'Cmd+Enter', label: 'End' },
			{ key: '?', label: 'Help' },
		];

		for (const shortcut of shortcuts) {
			const item = footer.createEl('div', { cls: 'tp-footer-shortcut' });
			item.createEl('span', { cls: 'tp-footer-key', text: shortcut.key });
			item.createEl('span', { cls: 'tp-footer-label', text: shortcut.label });
		}
	}

	private renderEmptyInbox() {
		const { contentEl } = this;
		const container = contentEl.createEl('div', { cls: 'tp-empty' });

		container.createEl('h2', { text: 'Inbox Empty!' });
		container.createEl('p', { text: 'All tasks have been processed. Great job!' });

		const closeButton = container.createEl('button', { text: 'Close' });
		closeButton.addEventListener('click', () => this.close());
	}

	private renderComplete() {
		const { contentEl } = this;

		// Determine completion type
		const deferredCount = this.stateMachine.getDeferredTaskCount();
		const dismissedCount = this.stateMachine.getDismissedTaskCount();
		const isInboxZero = this.sessionStats.tasksProcessed > 0
			&& this.sessionStats.tasksDismissed === 0
			&& deferredCount === 0
			&& dismissedCount === 0;

		// Apply conditional class
		const completionClass = isInboxZero ? 'tp-inbox-zero' : 'tp-partial-complete';
		const container = contentEl.createEl('div', {
			cls: `tp-complete tp-celebration ${completionClass}`
		});

		// Confetti container (CSS hides for partial)
		container.createEl('div', { cls: 'tp-confetti-container' });

		// Celebration header with animated checkmark
		const headerContainer = container.createEl('div', { cls: 'tp-celebration-header' });
		headerContainer.createEl('div', { cls: 'tp-celebration-checkmark' });

		// Conditional message based on completion type
		const messages = isInboxZero
			? ['Inbox Zero!', 'All Clear!', 'Crushed it!', 'Nice work!']
			: ['Good progress!', 'Nice session!'];
		const message = messages[Math.floor(Math.random() * messages.length)];
		headerContainer.createEl('h2', { text: message });

		const stats = container.createEl('div', { cls: 'tp-stats' });

		// Calculate duration
		const duration = Math.round((Date.now() - this.sessionStats.startTime) / 1000);
		const minutes = Math.floor(duration / 60);
		const seconds = duration % 60;

		// Session summary
		const summaryList = stats.createEl('ul', { cls: 'tp-session-summary' });

		// Tasks processed
		summaryList.createEl('li', {
			text: `${this.sessionStats.tasksProcessed} ${this.sessionStats.tasksProcessed === 1 ? 'task' : 'tasks'} processed in ${minutes}:${seconds.toString().padStart(2, '0')}`,
		});

		// Deferred tasks
		if (deferredCount > 0) {
			summaryList.createEl('li', {
				text: `${deferredCount} deferred to later`,
				cls: 'tp-stat-deferred',
			});
		}

		// Dismissed tasks
		if (this.sessionStats.tasksDismissed > 0) {
			summaryList.createEl('li', {
				text: `${this.sessionStats.tasksDismissed} dismissed (will return to inbox next session)`,
				cls: 'tp-stat-dismissed',
			});
		}

		// Average time per task
		if (this.sessionStats.tasksProcessed > 0) {
			const avgTime = Math.round(duration / this.sessionStats.tasksProcessed * 10) / 10;
			summaryList.createEl('li', {
				text: `Average: ${avgTime} seconds per task`,
				cls: 'tp-stat-avg',
			});
		}

		// Most common property change
		if (this.sessionStats.propertyChanges.length > 0) {
			const topChange = this.sessionStats.propertyChanges.sort((a, b) => b.count - a.count)[0];
			if (topChange.count > 1) {
				summaryList.createEl('li', {
					text: `Most common: ${topChange.property} = ${topChange.value} (${topChange.count} tasks)`,
					cls: 'tp-stat-common',
				});
			}
		}

		// For partial completion, show remaining count
		if (!isInboxZero) {
			const remainingCount = deferredCount + dismissedCount;
			if (remainingCount > 0) {
				summaryList.createEl('li', {
					text: `${remainingCount} ${remainingCount === 1 ? 'task' : 'tasks'} remaining for next session`,
					cls: 'tp-stat-remaining',
				});
			}
		}

		const buttons = container.createEl('div', { cls: 'tp-complete-buttons' });

		const doneButton = buttons.createEl('button', { text: 'Done', cls: 'mod-cta' });
		doneButton.addEventListener('click', () => this.close());

		// Trigger celebration animation after render
		setTimeout(() => {
			container.addClass('tp-celebration-active');
		}, 50);
	}

	private renderError(state: ModalState & { type: 'ERROR' }) {
		const { contentEl } = this;
		const container = contentEl.createEl('div', { cls: 'tp-error' });

		container.createEl('h2', { text: 'Error' });
		container.createEl('p', { text: state.error.message });

		if (state.recoverable) {
			const retryButton = container.createEl('button', { text: 'Retry' });
			retryButton.addEventListener('click', () => this.loadTasks());
		}

		const closeButton = container.createEl('button', { text: 'Close' });
		closeButton.addEventListener('click', () => this.close());
	}

	private renderSyncConflict(_state: ModalState & { type: 'SYNC_CONFLICT' }) {
		const { contentEl } = this;
		const container = contentEl.createEl('div', { cls: 'tp-conflict' });

		const task = this.stateMachine.getCurrentTask();

		container.createEl('h2', { text: 'Sync Conflict Detected' });
		container.createEl('p', {
			text: `"${task?.title || 'Task'}" was modified externally while you were editing it.`,
		});

		const buttons = container.createEl('div', { cls: 'tp-conflict-buttons' });

		const reloadBtn = buttons.createEl('button', { text: '[R] Reload' });
		reloadBtn.addEventListener('click', () => {
			this.stateMachine.send({ type: 'RESOLVE_CONFLICT', resolution: 'reload' });
		});

		const overwriteBtn = buttons.createEl('button', { text: '[O] Overwrite' });
		overwriteBtn.addEventListener('click', () => {
			this.stateMachine.send({ type: 'RESOLVE_CONFLICT', resolution: 'overwrite' });
		});

		const dismissBtn = buttons.createEl('button', { text: '[S] Dismiss' });
		dismissBtn.addEventListener('click', () => {
			this.stateMachine.send({ type: 'RESOLVE_CONFLICT', resolution: 'dismiss' });
		});

		// Keyboard handlers (use array to prevent duplicate registration)
		if (this.syncConflictUnsubscribers.length === 0) {
			const h1 = this.scope.register([], 'R', () => {
				this.stateMachine.send({ type: 'RESOLVE_CONFLICT', resolution: 'reload' });
				return false;
			});
			const h2 = this.scope.register([], 'O', () => {
				this.stateMachine.send({ type: 'RESOLVE_CONFLICT', resolution: 'overwrite' });
				return false;
			});
			const h3 = this.scope.register([], 'S', () => {
				this.stateMachine.send({ type: 'RESOLVE_CONFLICT', resolution: 'dismiss' });
				return false;
			});
			this.syncConflictUnsubscribers.push(h1, h2, h3);
		}
	}

	private renderHelp(previousState: ModalState) {
		const { contentEl } = this;
		const container = contentEl.createEl('div', { cls: 'tp-help' });

		// Set up keyboard handler for "any key to close"
		this.setupHelpKeyboardHandler();

		container.createEl('h2', { text: 'Keyboard Shortcuts' });

		// Task sorting info
		const infoBox = container.createEl('div', { cls: 'tp-help-info' });
		infoBox.createEl('p', {
			text: 'Tasks are sorted by creation date (oldest first) for FIFO inbox processing.',
			cls: 'tp-help-note'
		});

		// Build sections dynamically based on settings version
		const sections: { title: string; shortcuts: { key: string; label: string }[] }[] = [];

		// Build sections dynamically from property definitions
		const visibleProps = this.getVisiblePropertyDefinitions();

		// Group properties by type
		const selectProps = visibleProps.filter(p => p.type === 'select' || p.type === 'multiselect');
		const textProps = visibleProps.filter(p => p.type === 'text');
		const dateProps = visibleProps.filter(p => p.type === 'date');

		// Create section for each select/multiselect property
		for (const prop of selectProps) {
			if (prop.type === 'select' || prop.type === 'multiselect') {
				sections.push({
					title: prop.label,
					shortcuts: prop.options.map(o => ({
						key: o.shortcutKey,
						label: `${o.label}${o.description ? ` - ${o.description}` : ''}`,
					})),
				});
			}
		}

		// Create "Other" section for text/date properties
		if (textProps.length > 0 || dateProps.length > 0) {
			const otherShortcuts: { key: string; label: string }[] = [];

			for (const prop of textProps) {
				if (prop.type === 'text') {
					const description = prop.frontmatterKey === 'projects'
						? 'Open project selector'
						: prop.frontmatterKey === 'source'
						? 'Open task to add URL'
						: `Edit ${prop.label.toLowerCase()}`;

					otherShortcuts.push({
						key: prop.shortcutKey,
						label: description,
					});
				}
			}

			for (const prop of dateProps) {
				if (prop.type === 'date') {
					otherShortcuts.push({
						key: prop.shortcutKey,
						label: `Set ${prop.label.toLowerCase()}`,
					});
				}
			}

			if (otherShortcuts.length > 0) {
				sections.push({
					title: 'Other',
					shortcuts: otherShortcuts,
				});
			}
		}

		// Actions section
		sections.push({
			title: 'Actions',
			shortcuts: [
				{ key: '#', label: 'Archive task (add archive tag)' },
				{ key: 'Cmd+Backspace', label: 'Delete task (move to trash)' },
			],
		});

		// Navigation section
		sections.push({
			title: 'Navigation',
			shortcuts: [
				{ key: 'Enter', label: 'Save and next task' },
				{ key: 'Tab', label: 'Defer task (first press) / Dismiss (second press)' },
				{ key: 'Shift+Tab', label: 'Previous task' },
				{ key: 'Cmd+F', label: 'Search tasks' },
				{ key: 'Cmd+Enter', label: 'End session early' },
				{ key: 'Cmd+Z', label: 'Undo (current task)' },
				{ key: 'Cmd+Shift+Z', label: 'Redo (current task)' },
				{ key: 'Space', label: 'Toggle preview panel' },
				{ key: '? or F1', label: 'Show/hide this help' },
				{ key: 'Esc', label: 'Exit' },
			],
		});

		// Render all sections
		for (const section of sections) {
			const sectionEl = container.createEl('div', { cls: 'tp-help-section' });
			sectionEl.createEl('h3', { text: section.title });

			const list = sectionEl.createEl('ul');
			for (const shortcut of section.shortcuts) {
				const item = list.createEl('li');
				item.createEl('span', { cls: 'tp-help-key', text: shortcut.key });
				item.createEl('span', { text: ` - ${shortcut.label}` });
			}
		}

		container.createEl('p', {
			cls: 'tp-help-dismiss',
			text: 'Press any key to close',
		});
	}

	private renderSearch(state: ModalState & { type: 'SEARCHING' }) {
		const { contentEl } = this;
		const container = contentEl.createEl('div', { cls: 'tp-search' });

		// Search header
		const header = container.createEl('div', { cls: 'tp-search-header' });
		header.createEl('h2', { text: 'Search Tasks' });

		// Search input
		const inputContainer = container.createEl('div', { cls: 'tp-search-input-container' });
		const searchInput = inputContainer.createEl('input', {
			cls: 'tp-search-input',
			type: 'text',
			placeholder: 'Type to search tasks...',
			value: state.query,
		});

		// Auto-focus the input
		setTimeout(() => searchInput.focus(), 0);

		// Input event handler
		searchInput.addEventListener('input', (e) => {
			const target = e.target as HTMLInputElement;
			this.stateMachine.send({ type: 'UPDATE_SEARCH_QUERY', query: target.value });
		});

		// Keyboard navigation within search
		searchInput.addEventListener('keydown', (e) => {
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				this.stateMachine.send({ type: 'SEARCH_NAVIGATE', direction: 'down' });
			} else if (e.key === 'ArrowUp') {
				e.preventDefault();
				this.stateMachine.send({ type: 'SEARCH_NAVIGATE', direction: 'up' });
			} else if (e.key === 'Enter') {
				e.preventDefault();
				if (state.filteredIndices.length > 0) {
					// Clear action undo when navigating via search
					this.clearUndo();
					this.stateMachine.send({ type: 'SEARCH_SELECT' });
				}
			} else if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation(); // CRITICAL: Prevent Obsidian's Modal from receiving the event
				this.stateMachine.send({ type: 'CLOSE_SEARCH' });
			}
		});

		// Results list
		const resultsContainer = container.createEl('div', { cls: 'tp-search-results' });

		if (state.filteredIndices.length === 0) {
			resultsContainer.createEl('div', {
				cls: 'tp-search-no-results',
				text: state.query ? 'No matching tasks found' : 'No tasks in inbox',
			});
		} else {
			const tasks = this.stateMachine.getTasks();
			state.filteredIndices.forEach((taskIndex, resultIndex) => {
				const task = tasks[taskIndex];
				const isSelected = resultIndex === state.selectedResultIndex;

				const resultItem = resultsContainer.createEl('div', {
					cls: `tp-search-result ${isSelected ? 'tp-search-result-selected' : ''}`,
				});

				// Task number badge
				resultItem.createEl('span', {
					cls: 'tp-search-result-index',
					text: `${taskIndex + 1}`,
				});

				// Task title
				resultItem.createEl('span', {
					cls: 'tp-search-result-title',
					text: task.title,
				});

				// Click to select - pass taskIndex directly to avoid state race condition
				resultItem.addEventListener('click', () => {
					// Clear action undo when navigating via search
					this.clearUndo();
					this.stateMachine.send({ type: 'SEARCH_SELECT', taskIndex: taskIndex });
				});

				// Scroll selected item into view
				if (isSelected) {
					setTimeout(() => resultItem.scrollIntoView({ block: 'nearest' }), 0);
				}
			});
		}

		// Footer with hints
		const footer = container.createEl('div', { cls: 'tp-search-footer' });
		footer.createEl('span', { text: '↑↓ Navigate' });
		footer.createEl('span', { text: 'Enter Select' });
		footer.createEl('span', { text: 'Esc Close' });
	}

	private renderBatchConfirm(state: ModalState & { type: 'CONFIRMING_BATCH' }) {
		const { contentEl } = this;
		const container = contentEl.createEl('div', { cls: 'tp-batch-confirm' });

		container.createEl('h2', { text: 'Batch Apply' });
		container.createEl('p', {
			text: `Apply changes to ${state.selectedIndices.length} selected tasks?`,
		});

		const changes = container.createEl('div', { cls: 'tp-batch-changes' });
		for (const [key, value] of Object.entries(state.changes)) {
			changes.createEl('p', { text: `${key}: ${value}` });
		}

		const buttons = container.createEl('div', { cls: 'tp-batch-buttons' });

		const confirmBtn = buttons.createEl('button', { text: 'Apply' });
		confirmBtn.addEventListener('click', () => {
			this.stateMachine.send({ type: 'CONFIRM_BATCH' });
			this.executeBatchApply(state.selectedIndices, state.changes);
		});

		const cancelBtn = buttons.createEl('button', { text: 'Cancel' });
		cancelBtn.addEventListener('click', () => {
			this.stateMachine.send({ type: 'CANCEL_BATCH' });
		});
	}

	// ============================================================================
	// Keyboard Handlers
	// ============================================================================

	private setupKeyboardHandlers(_state: ModalState & { type: 'PROCESSING' }) {
		// Guard: Only register handlers once to prevent memory leak
		if (this.keyboardUnsubscribers.length > 0) {
			return;
		}

		// Helper to wrap handlers with titleEditMode guard
		// CRITICAL: When titleEditMode is true, we must NOT return false (which would consume the event).
		// Instead, return undefined to let the event propagate to the DOM input element.
		const guardedHandler = (fn: () => void | false): (() => false | undefined) => {
			return () => {
				if (this.titleEditMode) return; // Let event propagate to input (don't consume it)
				fn();
				return false;
			};
		};

		// Register dynamic property shortcuts
		for (const propDef of this.plugin.settings.propertyDefinitions) {
				if (propDef.type === 'select' || propDef.type === 'multiselect') {
					// Register shortcuts for each option
					for (const option of propDef.options) {
						const handler = this.scope.register([], option.shortcutKey, guardedHandler(() => {
							this.handlePropertyAssign(propDef.frontmatterKey, option.value);
						}));
						this.keyboardUnsubscribers.push(handler);
					}
				} else if (propDef.type === 'text') {
					// Special handling for text properties
					const handler = this.scope.register([], propDef.shortcutKey, guardedHandler(() => {
						if (propDef.frontmatterKey === 'projects') {
							this.openProjectSelector();
						} else if (propDef.frontmatterKey === 'source') {
							this.openSourceInput();
						}
						// Other text properties: Phase 6
					}));
					this.keyboardUnsubscribers.push(handler);
				} else if (propDef.type === 'date') {
					// Date picker shortcuts
					const handler = this.scope.register([], propDef.shortcutKey, guardedHandler(() => {
						// Get current value
						const pendingChanges = this.stateMachine.getPendingChanges();
						const task = this.stateMachine.getCurrentTask();
						const currentValue = propDef.frontmatterKey in pendingChanges
							? pendingChanges[propDef.frontmatterKey]
							: (task?.properties as any)?.[propDef.frontmatterKey] || '';

						// Open date picker modal
						new DatePickerModal(
							this.app,
							propDef as DatePropertyDefinition,
							currentValue,
							(date) => {
								this.stateMachine.send({
									type: 'ASSIGN_PROPERTY',
									property: propDef.frontmatterKey,
									value: date
								});
							}
						).open();
					}));
					this.keyboardUnsubscribers.push(handler);
				}
			}

			// Register global shortcuts from settings
			const globals = this.plugin.settings.globalShortcuts;

			this.keyboardUnsubscribers.push(
				this.scope.register([], globals.saveAndNext, guardedHandler(() => {
					this.saveAndNext();
				}))
			);

			this.keyboardUnsubscribers.push(
				this.scope.register([], globals.dismiss, guardedHandler(() => {
					this.dismissTask();
				}))
			);

			// N as alias for dismiss
			this.keyboardUnsubscribers.push(
				this.scope.register([], 'N', guardedHandler(() => {
					this.dismissTask();
				}))
			);

			this.keyboardUnsubscribers.push(
				this.scope.register(['Shift'], 'Tab', guardedHandler(() => {
					// Guard: Only proceed if we CAN go to previous task
					// Without this check, clearing handlers when navigation fails
					// leaves shortcuts permanently disabled (no render to re-register them)
					const state = this.stateMachine.getState();
					if (state.type !== 'PROCESSING' || state.currentIndex <= 0) {
						return; // Can't go back, don't clear handlers
					}

					// Clear action undo when navigating
					this.clearUndo();

					// Clear keyboard handlers and history before navigating back
					const task = this.stateMachine.getCurrentTask();
					this.clearKeyboardHandlers();
					if (task) this.taskEditHistory.delete(task.file.path);
					this.stateMachine.send({ type: 'PREVIOUS_TASK' });
				}))
			);

			// Undo - check for action undo first, then property undo
			this.keyboardUnsubscribers.push(
				this.scope.register(['Mod'], 'Z', guardedHandler(() => {
					// Try action undo first (dismiss/defer/archive)
					if (this.undoState) {
						this.handleUndo();
					} else {
						// Fall back to property undo
						this.undo();
					}
				}))
			);

			this.keyboardUnsubscribers.push(
				this.scope.register(['Mod', 'Shift'], 'Z', guardedHandler(() => {
					this.redo();
				}))
			);

			// Help toggles
			this.keyboardUnsubscribers.push(
				this.scope.register(['Shift'], '/', guardedHandler(() => {
					this.toggleHelp();
				}))
			);

			this.keyboardUnsubscribers.push(
				this.scope.register([], 'F1', guardedHandler(() => {
					this.toggleHelp();
				}))
			);

			// Space to toggle preview
			this.keyboardUnsubscribers.push(
				this.scope.register([], ' ', guardedHandler(() => {
					this.previewExpanded = !this.previewExpanded;
					this.render();
				}))
			);

			// O to open task in editor
			this.keyboardUnsubscribers.push(
				this.scope.register([], 'O', guardedHandler(() => {
					this.openTaskInEditor();
				}))
			);

			// R to rename task (inline title editing)
			this.keyboardUnsubscribers.push(
				this.scope.register([], 'R', guardedHandler(() => {
					this.titleEditMode = true;
					this.render();
				}))
			);

			// Archive
			this.keyboardUnsubscribers.push(
				this.scope.register(['Shift'], '3', guardedHandler(() => {
					this.archiveTask();
				}))
			);

			// Delete
			this.keyboardUnsubscribers.push(
				this.scope.register(['Mod'], 'Backspace', guardedHandler(() => {
					this.deleteTask();
				}))
			);

			// Search
			this.keyboardUnsubscribers.push(
				this.scope.register(['Mod'], 'F', guardedHandler(() => {
					// Clear undo when entering search (originalIndex becomes invalid)
					this.clearUndo();
					this.stateMachine.send({ type: 'OPEN_SEARCH' });
				}))
			);

			// Cmd+Enter to end session early
			this.keyboardUnsubscribers.push(
				this.scope.register(['Mod'], 'Enter', guardedHandler(() => {
					this.endSessionEarly();
				}))
			);

			// Escape - context-aware behavior
			this.keyboardUnsubscribers.push(
				this.scope.register([], 'Escape', () => {
					// Don't close modal if in title edit mode (DOM listener handles this)
					// Return undefined to let event propagate to DOM handler
					if (this.titleEditMode) {
						return;
					}

					// First, check if auto-advance is pending - cancel it instead of closing
					if (this.autoAdvanceTimeout !== null) {
						this.cancelAutoAdvance();
						return false;
					}

					const currentState = this.stateMachine.getState();
					if (currentState.type === 'SHOWING_HELP') {
						this.stateMachine.send({ type: 'HIDE_HELP' });
					} else {
						this.close();
					}
					return false;
				})
			);
	}

	/**
	 * Helper to toggle help screen (extracted for reuse)
	 */
	private toggleHelp() {
		const currentState = this.stateMachine.getState();
		if (currentState.type === 'SHOWING_HELP') {
			this.stateMachine.send({ type: 'HIDE_HELP' });
		} else {
			this.stateMachine.send({ type: 'SHOW_HELP' });
		}
	}


	// Helper for property assignment with visual feedback
	private handlePropertyAssign(property: string, value: string) {
		// Cancel any pending auto-advance since user is actively making changes
		this.cancelAutoAdvance();

		// Add visual feedback flash
		const optionEl = this.contentEl.querySelector(`[data-value="${value}"]`);
		optionEl?.classList.add('tp-key-flash');
		setTimeout(() => optionEl?.classList.remove('tp-key-flash'), 200);

		// Get property definition to check if multiselect
		const propDef = this.getPropertyDefinition(property);

		// Check if clicking on already selected value (toggle off)
		const pendingChanges = this.stateMachine.getPendingChanges();
		const task = this.stateMachine.getCurrentTask();

		// Track history for undo/redo (before making changes)
		if (task) {
			const history = this.getTaskHistory(task.file.path);
			// Use deep copy to prevent multiselect array corruption
			history.past.push(JSON.parse(JSON.stringify(pendingChanges)));
			history.future = []; // Clear redo stack when new change is made

			// Limit history depth to prevent memory leak
			const MAX_HISTORY_DEPTH = 50;
			if (history.past.length > MAX_HISTORY_DEPTH) {
				history.past.shift(); // Remove oldest entry
			}
		}

		// Determine the effective current value (pending change takes precedence)
		const effectiveValue = property in pendingChanges
			? pendingChanges[property]
			: task?.properties?.[property as keyof typeof task.properties];

		// Handle multiselect properties
		if (propDef && propDef.type === 'multiselect') {
			const currentValues = Array.isArray(effectiveValue) ? effectiveValue : [];

			// Toggle value in/out of array
			let newValues: string[];
			if (currentValues.includes(value)) {
				// Remove value
				newValues = currentValues.filter((v: string) => v !== value);
			} else {
				// Add value
				newValues = [...currentValues, value];

				// Check max selections
				const multiDef = propDef as MultiselectPropertyDefinition;
				if (multiDef.maxSelections && newValues.length > multiDef.maxSelections) {
					new Notice(`Maximum ${multiDef.maxSelections} selections allowed`);
					return;
				}
			}

			this.stateMachine.send({
				type: 'ASSIGN_PROPERTY',
				property,
				value: newValues
			});
		} else {
			// Handle single-select properties
			if (effectiveValue === value) {
				// Toggle off: set to empty string to clear the property (but keep it in frontmatter)
				this.stateMachine.send({
					type: 'ASSIGN_PROPERTY',
					property,
					value: '',  // Empty string means "cleared"
				});
			} else {
				// Assign new value
				this.stateMachine.send({
					type: 'ASSIGN_PROPERTY',
					property,
					value,
				});
			}
		}

		// Auto-advance: If all required properties are now filled, auto-save
		this.checkAutoAdvance();
	}

	/**
	 * Check if all required properties are filled and auto-advance if enabled
	 */
	private checkAutoAdvance(): void {
		// Check if auto-advance is enabled
		if (!this.plugin.settings.autoAdvanceOnComplete) return;

		// Get current task and pending changes
		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		const pendingChanges = this.stateMachine.getPendingChanges();
		const requiredProps = this.getRequiredPropertyDefinitions();

		// Check if all required properties have values (pending or existing)
		for (const prop of requiredProps) {
			const pendingValue = pendingChanges[prop.frontmatterKey];
			const existingValue = task.properties?.[prop.frontmatterKey as keyof typeof task.properties];

			// Use pending value if it exists, otherwise use existing value
			const effectiveValue = prop.frontmatterKey in pendingChanges ? pendingValue : existingValue;

			// Check if value is empty
			if (prop.type === 'select' || prop.type === 'text' || prop.type === 'date') {
				if (!effectiveValue || effectiveValue === '') return; // Not filled
			} else if (prop.type === 'multiselect') {
				if (!effectiveValue || (Array.isArray(effectiveValue) && effectiveValue.length === 0)) return;
			}
		}

		// All required properties are filled - auto-save with 400ms delay
		// Clear any pending auto-advance to prevent rapid-fire saves
		if (this.autoAdvanceTimeout !== null) {
			window.clearTimeout(this.autoAdvanceTimeout);
		}

		// Visual feedback: highlight the last property briefly
		const container = this.contentEl.querySelector('.tp-container');
		if (container) {
			container.addClass('tp-auto-advance-pending');
		}

		this.autoAdvanceTimeout = window.setTimeout(() => {
			this.autoAdvanceTimeout = null;
			// Remove visual feedback
			if (container) {
				container.removeClass('tp-auto-advance-pending');
			}
			this.saveAndNext();
		}, 400);
	}

	/**
	 * Cancel any pending auto-advance (called on user interaction)
	 */
	private cancelAutoAdvance(): void {
		if (this.autoAdvanceTimeout !== null) {
			window.clearTimeout(this.autoAdvanceTimeout);
			this.autoAdvanceTimeout = null;
			// Remove visual feedback
			const container = this.contentEl.querySelector('.tp-container');
			if (container) {
				container.removeClass('tp-auto-advance-pending');
			}
		}
	}

	// ============================================================================
	// Actions
	// ============================================================================

	/**
	 * Rename a task (file) to a new title.
	 * Uses Obsidian's vault.rename() which handles link updates automatically.
	 */
	private async renameTask(task: Task, newTitle: string) {
		try {
			const file = task.file;
			const folder = file.parent?.path || '';
			const newPath = folder ? `${folder}/${newTitle}.md` : `${newTitle}.md`;

			// Check if file already exists
			const existingFile = this.app.vault.getAbstractFileByPath(newPath);
			if (existingFile) {
				new Notice(`A file with the name "${newTitle}" already exists.`);
				return;
			}

			await this.app.fileManager.renameFile(file, newPath);

			// Update the task in our local state
			task.title = newTitle;

			new Notice(`Renamed to "${newTitle}"`);
		} catch (error) {
			console.error('Failed to rename task:', error);
			new Notice('Failed to rename task. See console for details.');
		}
	}

	private async openProjectSelector() {
		const projects = await this.plugin.getProjectSuggestions();

		new ProjectSuggestModal(this.app, projects, (project) => {
			this.stateMachine.send({
				type: 'ASSIGN_PROPERTY',
				property: 'projects',
				value: [`[[${project}]]`],
			});
		}).open();
	}

	/**
	 * Open the current task in Obsidian's editor.
	 * Closes the modal after opening. Shows confirmation if there are unsaved changes.
	 */
	private openTaskInEditor() {
		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		const pendingChanges = this.stateMachine.getPendingChanges();
		const hasUnsavedChanges = Object.keys(pendingChanges).length > 0;

		if (hasUnsavedChanges) {
			// Show confirmation dialog
			new ConfirmWithChangesModal(this.app, {
				title: 'Unsaved Changes',
				message: 'You have unsaved changes. Discard them and open the note?',
				actionLabel: 'Discard & Open',
				hasPendingChanges: false,
				onSaveAndAction: () => {
					this.close();
					this.app.workspace.openLinkText(task.file.path, '', false);
				},
				onDiscardAndAction: () => {
					this.close();
					this.app.workspace.openLinkText(task.file.path, '', false);
				},
				onCancel: () => {}
			}).open();
		} else {
			// No unsaved changes - just close and open
			this.close();
			this.app.workspace.openLinkText(task.file.path, '', false);
		}
	}

	private openTaskNote() {
		const task = this.stateMachine.getCurrentTask();
		if (task) {
			this.app.workspace.openLinkText(task.file.path, '', true);
		}
	}

	private openSourceInput() {
		this.showSourceInput = true;
		this.render();
	}

	private saveSourceUrl(url: string) {
		const trimmedUrl = url.trim();
		if (trimmedUrl) {
			this.stateMachine.send({
				type: 'ASSIGN_PROPERTY',
				property: 'source',
				value: trimmedUrl,
			});
		}
		this.showSourceInput = false;
		this.sourceInputEl = null;
		this.render();
	}

	private cancelSourceInput() {
		this.showSourceInput = false;
		this.sourceInputEl = null;
		this.render();
	}

	private async saveAndNext() {
		// Clear action undo when saving
		this.clearUndo();

		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		const pendingChanges = this.stateMachine.getPendingChanges();

		// Check if we have any changes to save
		if (Object.keys(pendingChanges).length === 0) {
			new Notice('No changes to save. Press Tab to defer.');
			return;
		}

		this.stateMachine.send({ type: 'SAVE_AND_NEXT' });

		try {
			// Record undo entries
			for (const [key, value] of Object.entries(pendingChanges)) {
				this.undoStack.push({
					timestamp: Date.now(),
					filePath: task.file.path,
					property: key,
					oldValue: (task.properties as any)[key],
					newValue: value,
					mtime: task.mtime,
				});
			}

			// Limit undo stack to 100 entries
			while (this.undoStack.length > 100) {
				this.undoStack.shift();
			}

			// Persist undo history
			await this.plugin.saveUndoHistory(this.undoStack);

			// Write changes
			await this.writeQueue.enqueueWithRetry(task.file, pendingChanges, task.mtime);

			// Update in-memory task to prevent stale data on backward navigation
			Object.assign(task.properties, pendingChanges);
			task.mtime = task.file.stat.mtime;

			// Update stats
			this.sessionStats.tasksProcessed++;
			for (const [key, value] of Object.entries(pendingChanges)) {
				const existing = this.sessionStats.propertyChanges.find(
					c => c.property === key && c.value === String(value)
				);
				if (existing) {
					existing.count++;
				} else {
					this.sessionStats.propertyChanges.push({
						property: key,
						value: String(value),
						count: 1,
					});
				}
			}

			const progress = this.stateMachine.getProgress();
			this.announce(`Saved task ${progress.current + 1} of ${progress.total}`);

			// Trigger save feedback animation
			this.triggerSaveFeedback();

			// Clear history for saved task to prevent memory leak
			this.taskEditHistory.delete(task.file.path);

			this.stateMachine.send({ type: 'SAVE_SUCCESS' });
		} catch (error) {
			if (error instanceof SyncConflictError) {
				this.stateMachine.send({
					type: 'SYNC_CONFLICT',
					externalChanges: {},
				});
			} else {
				this.stateMachine.send({ type: 'SAVE_ERROR', error: error as Error });
			}
		}
	}

	/**
	 * Trigger visual feedback after successful save
	 *
	 * Note: Per-save animations were removed because the modal re-renders
	 * on SAVE_SUCCESS, destroying DOM elements before animations complete.
	 * Visual feedback now comes from the progress bar's "heating up" effect
	 * at 75%+ and the completion screen celebration.
	 */
	private triggerSaveFeedback() {
		// Intentionally empty - see comment above
	}

	/**
	 * End session early (Cmd+Enter)
	 * Shows confirmation based on settings and whether there are unsaved changes
	 */
	private endSessionEarly() {
		const pendingChanges = this.stateMachine.getPendingChanges();
		const hasPendingChanges = Object.keys(pendingChanges).length > 0;
		const confirmEnabled = this.plugin.settings.confirmations.endSession;

		// If no confirmation needed OR no pending changes, just end
		if (!confirmEnabled || !hasPendingChanges) {
			this.executeEndSession();
			return;
		}

		// Confirmation enabled with pending changes: 3-option dialog
		const changesSummary = generateChangesSummary(pendingChanges);
		new ConfirmWithChangesModal(this.app, {
			title: 'Unsaved Changes',
			message: 'You have made changes to this task.',
			actionLabel: 'Close',
			hasPendingChanges: true,
			changesSummary,
			onSaveAndAction: async () => {
				await this.saveCurrentTask();
				this.executeEndSession();
			},
			onDiscardAndAction: () => this.executeEndSession(),
			onCancel: () => {}
		}).open();
	}

	/**
	 * Execute end session (dismiss all remaining tasks to reach complete state)
	 */
	private executeEndSession() {
		// Clear action undo when ending session
		this.clearUndo();

		// Dismiss all remaining tasks to reach complete state (with safety bound)
		const MAX_ITERATIONS = 1000;
		let safetyCounter = 0;
		while (this.stateMachine.getState().type === 'PROCESSING' && safetyCounter++ < MAX_ITERATIONS) {
			this.stateMachine.send({ type: 'DISMISS_TASK' });
		}
	}

	/**
	 * Handle Tab key: Defer first time, Dismiss second time
	 * - First press: Defer task (move to end)
	 * - Second press on same task: Dismiss task (remove from session)
	 *
	 * Confirmation logic based on settings.confirmations
	 */
	private dismissTask() {
		const state = this.stateMachine.getState();
		if (state.type !== 'PROCESSING') return;

		const pendingChanges = state.pendingChanges;
		const hasPendingChanges = Object.keys(pendingChanges).length > 0;
		const isDeferred = this.stateMachine.isCurrentTaskDeferred();

		// SECOND PRESS (already deferred) - DISMISS
		if (isDeferred) {
			const confirmEnabled = this.plugin.settings.confirmations.dismiss;

			if (!confirmEnabled) {
				// No confirmation: auto-save if needed, then dismiss
				if (hasPendingChanges) {
					this.saveCurrentTask()
						.then(() => this.executeDismiss(false))
						.catch(error => {
							new Notice('Save failed - dismiss cancelled');
						});
				} else {
					this.executeDismiss(false);
				}
				return;
			}

			// Confirmation enabled
			if (!hasPendingChanges) {
				// 2-option dialog: [Dismiss] [Cancel]
				new ConfirmWithChangesModal(this.app, {
					title: 'Dismiss Task?',
					message: 'Dismiss this task? It will return to inbox next session.',
					actionLabel: 'Dismiss',
					hasPendingChanges: false,
					onSaveAndAction: () => {}, // Not used for 2-option
					onDiscardAndAction: () => this.executeDismiss(false),
					onCancel: () => {}
				}).open();
			} else {
				// 3-option dialog: [Save + Dismiss] [Discard] [Cancel]
				const changesSummary = generateChangesSummary(pendingChanges);
				new ConfirmWithChangesModal(this.app, {
					title: 'Unsaved Changes',
					message: 'You have made changes to this task.',
					actionLabel: 'Dismiss',
					hasPendingChanges: true,
					changesSummary,
					onSaveAndAction: async () => {
						await this.saveCurrentTask();
						this.executeDismiss(false); // No changes after save
					},
					onDiscardAndAction: () => this.executeDismiss(true), // Discarding changes
					onCancel: () => {}
				}).open();
			}
			return;
		}

		// FIRST PRESS - DEFER
		const confirmEnabled = this.plugin.settings.confirmations.defer;

		if (!confirmEnabled) {
			// No confirmation: auto-save if needed, then defer
			if (hasPendingChanges) {
				this.saveCurrentTask()
					.then(() => this.executeDefer(false))
					.catch(error => {
						new Notice('Save failed - defer cancelled');
					});
			} else {
				this.executeDefer(false);
			}
			return;
		}

		// Confirmation enabled
		if (!hasPendingChanges) {
			// 2-option dialog: [Defer] [Cancel]
			new ConfirmWithChangesModal(this.app, {
				title: 'Defer Task?',
				message: 'Move this task to end of queue?',
				actionLabel: 'Defer',
				hasPendingChanges: false,
				onSaveAndAction: () => {}, // Not used for 2-option
				onDiscardAndAction: () => this.executeDefer(false),
				onCancel: () => {}
			}).open();
		} else {
			// 3-option dialog: [Save + Defer] [Discard] [Cancel]
			const changesSummary = generateChangesSummary(pendingChanges);
			new ConfirmWithChangesModal(this.app, {
				title: 'Unsaved Changes',
				message: 'You have made changes to this task.',
				actionLabel: 'Defer',
				hasPendingChanges: true,
				changesSummary,
				onSaveAndAction: async () => {
					await this.saveCurrentTask();
					this.executeDefer(false);
				},
				onDiscardAndAction: () => this.executeDefer(true),
				onCancel: () => {}
			}).open();
		}
	}

	/**
	 * Execute dismiss action and setup undo state
	 * @param discardedChanges - True if we discarded unsaved changes
	 */
	private executeDismiss(discardedChanges: boolean) {
		const state = this.stateMachine.getState();
		if (state.type !== 'PROCESSING') return;

		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		// Store undo state BEFORE state changes
		this.undoState = {
			action: 'dismiss',
			task: task,
			originalIndex: state.currentIndex,
			pendingChanges: state.pendingChanges,
			timestamp: Date.now()
		};

		// Execute dismiss
		this.sessionStats.tasksDismissed++;
		this.announce('Task dismissed');
		this.stateMachine.send({ type: 'DISMISS_TASK' });

		// Show undo toast
		const message = discardedChanges
			? 'Task dismissed (changes discarded)'
			: 'Task dismissed';
		this.showUndoToast(message, discardedChanges);
	}

	/**
	 * Execute defer action and setup undo state
	 * @param discardedChanges - True if we discarded unsaved changes
	 */
	private executeDefer(discardedChanges: boolean) {
		const state = this.stateMachine.getState();
		if (state.type !== 'PROCESSING') return;

		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		// Store undo state BEFORE state changes
		this.undoState = {
			action: 'defer',
			task: task,
			originalIndex: state.currentIndex,
			pendingChanges: state.pendingChanges,
			timestamp: Date.now()
		};

		// Execute defer
		this.announce('Task deferred - you will see this later');
		this.stateMachine.send({ type: 'DEFER_TASK' });

		// Show undo toast
		const message = discardedChanges
			? 'Task deferred (changes discarded)'
			: 'Task deferred';
		this.showUndoToast(message, discardedChanges);
	}

	/**
	 * Archive task (add #archive tag)
	 * Uses confirmation logic based on settings
	 */
	private archiveTask() {
		const state = this.stateMachine.getState();
		if (state.type !== 'PROCESSING') return;

		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		const pendingChanges = state.pendingChanges;
		const hasPendingChanges = Object.keys(pendingChanges).length > 0;
		const confirmEnabled = this.plugin.settings.confirmations.archive;

		if (!confirmEnabled) {
			// No confirmation: auto-save if needed, then archive
			if (hasPendingChanges) {
				this.saveCurrentTask()
					.then(() => this.executeArchive(false))
					.catch(error => {
						new Notice('Save failed - archive cancelled');
					});
			} else {
				this.executeArchive(false);
			}
			return;
		}

		// Confirmation enabled
		if (!hasPendingChanges) {
			// 2-option dialog: [Archive] [Cancel]
			new ConfirmWithChangesModal(this.app, {
				title: 'Archive Task?',
				message: 'This will add the "archive" tag. Task will be removed from inbox.',
				actionLabel: 'Archive',
				hasPendingChanges: false,
				onSaveAndAction: () => {}, // Not used for 2-option
				onDiscardAndAction: () => this.executeArchive(false),
				onCancel: () => {}
			}).open();
		} else {
			// 3-option dialog: [Save + Archive] [Discard] [Cancel]
			const changesSummary = generateChangesSummary(pendingChanges);
			new ConfirmWithChangesModal(this.app, {
				title: 'Unsaved Changes',
				message: 'You have made changes to this task.',
				actionLabel: 'Archive',
				hasPendingChanges: true,
				changesSummary,
				onSaveAndAction: async () => {
					await this.saveCurrentTask();
					this.executeArchive(false);
				},
				onDiscardAndAction: () => this.executeArchive(true),
				onCancel: () => {}
			}).open();
		}
	}

	/**
	 * Execute archive action and setup undo state
	 * @param discardedChanges - True if we discarded unsaved changes
	 */
	private async executeArchive(discardedChanges: boolean) {
		const state = this.stateMachine.getState();
		if (state.type !== 'PROCESSING') return;

		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		try {
			// Store undo state BEFORE state changes
			this.undoState = {
				action: 'archive',
				task: task,
				originalIndex: state.currentIndex,
				pendingChanges: state.pendingChanges,
				timestamp: Date.now()
			};

			// Get current tags from metadata cache
			const cache = this.app.metadataCache.getFileCache(task.file);
			const currentTags = cache?.frontmatter?.tags || [];

			// Build new tags array with 'archive' appended
			let newTags: string[];
			if (Array.isArray(currentTags)) {
				newTags = currentTags.includes('archive')
					? currentTags
					: [...currentTags, 'archive'];
			} else if (typeof currentTags === 'string') {
				newTags = currentTags === 'archive'
					? [currentTags]
					: [currentTags, 'archive'];
			} else {
				newTags = ['archive'];
			}

			// Write the updated tags
			await this.writeQueue.enqueue(task.file, { tags: newTags }, task.mtime);

			this.announce('Task archived');
			this.stateMachine.send({ type: 'DISMISS_TASK' });

			// Show undo toast
			const message = discardedChanges
				? 'Task archived (changes discarded)'
				: 'Task archived';
			this.showUndoToast(message, discardedChanges);

		} catch (error) {
			new Notice(`Failed to archive: ${(error as Error).message}`);
			this.clearUndo(); // Clear undo on error
		}
	}

	/**
	 * Delete task (move to trash)
	 * Shows confirmation with enhanced warning if changes exist
	 */
	private deleteTask() {
		const state = this.stateMachine.getState();
		if (state.type !== 'PROCESSING') return;

		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		const pendingChanges = state.pendingChanges;
		const hasPendingChanges = Object.keys(pendingChanges).length > 0;
		const confirmEnabled = this.plugin.settings.confirmations.delete;

		if (!confirmEnabled) {
			// No confirmation: instant delete
			this.executeDelete();
			return;
		}

		// Confirmation enabled
		if (!hasPendingChanges) {
			// 2-option dialog: [Delete] [Cancel]
			new ConfirmWithChangesModal(this.app, {
				title: '⚠️ Delete Task Permanently?',
				message: `This will move "${task.title}" to system trash.`,
				actionLabel: 'Delete',
				hasPendingChanges: false,
				isDestructive: true, // Apply red destructive styling
				onSaveAndAction: () => {}, // Not used
				onDiscardAndAction: () => this.executeDelete(),
				onCancel: () => {}
			}).open();
		} else {
			// 3-option dialog: [Save + Delete] [Delete Without Saving] [Cancel]
			const changesSummary = generateChangesSummary(pendingChanges);
			new ConfirmWithChangesModal(this.app, {
				title: '⚠️ Delete Task Permanently?',
				message: `This will permanently delete "${task.title}".`,
				actionLabel: 'Delete',
				hasPendingChanges: true,
				isDestructive: true, // Apply red destructive styling
				changesSummary,
				onSaveAndAction: async () => {
					await this.saveCurrentTask();
					this.executeDelete();
				},
				onDiscardAndAction: () => this.executeDelete(),
				onCancel: () => {}
			}).open();
		}
	}

	/**
	 * Execute delete action (no undo available)
	 */
	private async executeDelete() {
		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		try {
			// Move to system trash (recoverable from system)
			await this.app.vault.trash(task.file, true);

			this.announce('Task deleted');
			new Notice('Task moved to trash');
			this.stateMachine.send({ type: 'TASK_DELETED' });

			// Note: No undo for delete (use system trash recovery)

		} catch (error) {
			new Notice(`Failed to delete: ${(error as Error).message}`);
		}
	}

	/**
	 * Helper to save current task
	 * Used by confirmation dialogs to save before action
	 */
	private async saveCurrentTask() {
		const state = this.stateMachine.getState();
		if (state.type !== 'PROCESSING') return;

		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		const pendingChanges = state.pendingChanges;
		if (Object.keys(pendingChanges).length === 0) return;

		try {
			// Record undo entries
			for (const [key, value] of Object.entries(pendingChanges)) {
				const undoEntry: UndoEntry = {
					timestamp: Date.now(),
					filePath: task.file.path,
					property: key,
					oldValue: (task.properties as any)[key],
					newValue: value,
					mtime: task.mtime,
				};
				this.undoStack.push(undoEntry);
			}

			// Write changes
			await this.writeQueue.enqueueWithRetry(task.file, pendingChanges, task.mtime);

			// Update in-memory task to prevent stale data
			Object.assign(task.properties, pendingChanges);
			task.mtime = task.file.stat.mtime;

			// Update stats
			for (const [key, value] of Object.entries(pendingChanges)) {
				const existing = this.sessionStats.propertyChanges.find(
					pc => pc.property === key && pc.value === String(value)
				);
				if (existing) {
					existing.count++;
				} else {
					this.sessionStats.propertyChanges.push({
						property: key,
						value: String(value),
						count: 1,
					});
				}
			}

		} catch (error) {
			new Notice(`Failed to save: ${(error as Error).message}`);
			throw error; // Re-throw so caller knows save failed
		}
	}

	// ============================================================================
	// Per-Task Edit History Helpers
	// ============================================================================

	private getTaskHistory(taskPath: string): TaskEditHistory {
		if (!this.taskEditHistory.has(taskPath)) {
			this.taskEditHistory.set(taskPath, {
				past: [],
				present: {},
				future: [],
			});
		}
		return this.taskEditHistory.get(taskPath)!;
	}

	private saveCurrentTaskHistory(): void {
		const task = this.stateMachine.getCurrentTask();
		if (!task) return;
		const history = this.getTaskHistory(task.file.path);
		history.present = this.stateMachine.getPendingChanges();
	}

	// ============================================================================
	// Undo/Redo Methods
	// ============================================================================

	private syncHistoryToStateMachine(changes: FrontmatterUpdates): void {
		// Clear all pending changes first
		const currentChanges = this.stateMachine.getPendingChanges();
		for (const key of Object.keys(currentChanges)) {
			this.stateMachine.send({ type: 'UNDO_PENDING_CHANGE', property: key });
		}

		// Apply new changes
		for (const [key, value] of Object.entries(changes)) {
			this.stateMachine.send({ type: 'ASSIGN_PROPERTY', property: key, value });
		}

		// Clear action undo when user makes property changes (but not during undo restoration)
		if (!this._restoringUndo) {
			this.clearUndo();
		}
	}

	private undo(): void {
		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		const history = this.getTaskHistory(task.file.path);

		if (history.past.length === 0) {
			new Notice('Nothing to undo');
			this.announce('Nothing to undo');
			return;
		}

		// Push current state machine changes to future (for redo)
		const currentPending = this.stateMachine.getPendingChanges();
		history.future.push(JSON.parse(JSON.stringify(currentPending)));

		// Pop from past, make it present
		history.present = history.past.pop()!;

		// Sync with state machine
		this.syncHistoryToStateMachine(history.present);

		this.announce('Undo');
	}

	private redo(): void {
		const task = this.stateMachine.getCurrentTask();
		if (!task) return;

		const history = this.getTaskHistory(task.file.path);

		if (history.future.length === 0) {
			new Notice('Nothing to redo');
			this.announce('Nothing to redo');
			return;
		}

		// Push current state machine changes to past
		const currentPending = this.stateMachine.getPendingChanges();
		history.past.push(JSON.parse(JSON.stringify(currentPending)));

		// Pop from future, make it present
		history.present = history.future.pop()!;

		// Sync with state machine
		this.syncHistoryToStateMachine(history.present);

		this.announce('Redo');
	}

	private async executeBatchApply(indices: number[], changes: FrontmatterUpdates) {
		const tasks = this.stateMachine.getTasks();
		const checkpointName = `batch-${Date.now()}`;

		this.writeQueue.createCheckpoint(checkpointName);

		try {
			for (const index of indices) {
				const task = tasks[index];
				if (!task) continue;

				// Record for undo
				for (const [key, value] of Object.entries(changes)) {
					const undoEntry: UndoEntry = {
						timestamp: Date.now(),
						filePath: task.file.path,
						property: key,
						oldValue: (task.properties as any)[key],
						newValue: value,
						mtime: task.mtime,
					};
					this.writeQueue.addToCheckpoint(checkpointName, undoEntry);
					this.undoStack.push(undoEntry);
				}

				await this.writeQueue.enqueueWithRetry(task.file, changes, task.mtime);
			}

			this.writeQueue.clearCheckpoint(checkpointName);
			new Notice(`Updated ${indices.length} tasks`);
			this.stateMachine.send({ type: 'SAVE_SUCCESS' });
		} catch (error) {
			// Rollback on error
			await this.writeQueue.rollbackTo(checkpointName);
			new Notice(`Batch apply failed: ${(error as Error).message}`);
			this.stateMachine.send({ type: 'SAVE_ERROR', error: error as Error });
		}
	}

	// ============================================================================
	// Undo State Management
	// ============================================================================

	/**
	 * Show undo feedback by re-rendering footer with undo shortcut
	 * @param message - Not used (kept for API compatibility)
	 * @param isWarning - Not used (kept for API compatibility)
	 */
	private showUndoToast(message: string, isWarning: boolean = false) {
		// Footer integration: Just trigger re-render to show undo in footer
		// The footer will check this.undoState and render undo shortcut if available
		this.render();

		// Clear any existing timeout to prevent stacked callbacks on rapid presses
		if (this.undoTimeout !== null) {
			window.clearTimeout(this.undoTimeout);
			this.undoTimeout = null;
		}

		// Setup auto-clear timeout
		this.undoTimeout = window.setTimeout(() => {
			this.clearUndo();
		}, 5000);
	}

	/**
	 * Hide undo feedback by re-rendering footer (no-op for footer integration)
	 */
	private hideUndoToast() {
		// Footer integration: undo disappears when footer re-renders without undoState
		// No separate DOM element to remove
	}

	/**
	 * Clear undo state and trigger re-render to update footer
	 */
	private clearUndo() {
		this.undoState = null;

		if (this.undoTimeout !== null) {
			window.clearTimeout(this.undoTimeout);
			this.undoTimeout = null;
		}

		// Trigger re-render to remove undo from footer
		this.render();
	}

	/**
	 * Handle Cmd+Z undo action
	 * Restores the last dismissed/deferred/archived task
	 */
	private async handleUndo() {
		if (!this.undoState) {
			// No undo available
			new Notice('Undo expired (5s limit)');
			return;
		}

		if (Date.now() - this.undoState.timestamp > 5000) {
			// Expired - clear and notify user
			this.clearUndo();
			new Notice('Undo expired (5s limit)');
			return;
		}

		const { action, task, originalIndex, pendingChanges } = this.undoState;

		try {
			// Get current tasks array (need to mutate it)
			const tasks = this.stateMachine.getTasks();

			if (action === 'dismiss') {
				// Re-insert dismissed task at original position
				tasks.splice(originalIndex, 0, task);

				// Remove from dismissed set
				const context = this.stateMachine.getContext();
				context.dismissedTaskIds.delete(task.file.path);

				// Decrement dismissed counter
				this.sessionStats.tasksDismissed--;

			} else if (action === 'defer') {
				// Remove task from end of queue
				const deferredIndex = tasks.findIndex(t => t.file.path === task.file.path);
				if (deferredIndex !== -1) {
					tasks.splice(deferredIndex, 1);
				}

				// Re-insert at original position
				tasks.splice(originalIndex, 0, task);

				// Remove from deferred set
				const context = this.stateMachine.getContext();
				context.deferredTaskIds.delete(task.file.path);

			} else if (action === 'archive') {
				// Re-insert task at original position
				tasks.splice(originalIndex, 0, task);

				// CRITICAL: Remove archive tag that was added during archive action
				try {
					const cache = this.app.metadataCache.getFileCache(task.file);
					const currentTags = cache?.frontmatter?.tags || [];

					let newTags: string[];
					if (Array.isArray(currentTags)) {
						newTags = currentTags.filter(t => t !== 'archive');
					} else if (typeof currentTags === 'string') {
						newTags = currentTags === 'archive' ? [] : [currentTags];
					} else {
						newTags = [];
					}

					// Remove archive tag and wait for completion to update mtime
					await this.writeQueue.enqueue(task.file, { tags: newTags }, task.file.stat.mtime);
					// Update task mtime to prevent "modified externally" on next action
					task.mtime = task.file.stat.mtime;
				} catch (error) {
					console.error('Failed to remove archive tag during undo:', error);
					new Notice('Undo succeeded but archive tag remains');
				}
			}

			// Navigate to restored task with pending changes
			this.stateMachine.send({
				type: 'GOTO_TASK',
				taskIndex: originalIndex
			});

			// Restore pending changes with flag to prevent clearing undo
			this._restoringUndo = true;
			const state = this.stateMachine.getState();
			if (state.type === 'PROCESSING') {
				// Apply pending changes to state
				for (const [key, value] of Object.entries(pendingChanges)) {
					this.stateMachine.send({
						type: 'ASSIGN_PROPERTY',
						property: key,
						value: value
					});
				}
			}
			this._restoringUndo = false;

			new Notice('Undone');
			this.clearUndo();

		} catch (error) {
			console.error('Undo failed:', error);
			new Notice('Undo failed');
			this.clearUndo();
		}
	}
}


// ============================================================================
// Project Suggest Modal
// ============================================================================

class ProjectSuggestModal extends SuggestModal<string> {
	private projects: string[];
	private onSelect: (project: string) => void;

	constructor(app: App, projects: string[], onSelect: (project: string) => void) {
		super(app);
		this.projects = projects;
		this.onSelect = onSelect;
		this.setPlaceholder('Select a project...');
	}

	onOpen() {
		super.onOpen();
		// Add hint about creating new projects
		const hint = this.inputEl.parentElement?.createEl('div', {
			cls: 'tp-project-hint',
			text: 'Tip: Type a new name to create a project'
		});
		if (hint) {
			hint.style.fontSize = '12px';
			hint.style.color = 'var(--text-muted)';
			hint.style.marginTop = '8px';
			hint.style.marginBottom = '8px';
		}
	}

	getSuggestions(query: string): string[] {
		const filtered = this.projects.filter(p =>
			p.toLowerCase().includes(query.toLowerCase())
		);

		// If query is not empty and doesn't exactly match an existing project, add create option
		if (query.trim() && !this.projects.includes(query.trim())) {
			// Add create option at the top
			return [`__CREATE__:${query.trim()}`, ...filtered];
		}

		return filtered;
	}

	renderSuggestion(project: string, el: HTMLElement) {
		// Check if this is a create option
		if (project.startsWith('__CREATE__:')) {
			const projectName = project.substring('__CREATE__:'.length);
			const container = el.createEl('div', { cls: 'tp-project-create-option' });
			container.createEl('span', { text: '+ Create ', cls: 'tp-create-prefix' });
			container.createEl('span', { text: `"${projectName}"`, cls: 'tp-create-name' });
		} else {
			el.createEl('div', { text: project });
		}
	}

	onChooseSuggestion(project: string) {
		// Check if this is a create option
		if (project.startsWith('__CREATE__:')) {
			const projectName = project.substring('__CREATE__:'.length);
			this.onSelect(projectName);
		} else {
			this.onSelect(project);
		}
	}
}
