import { Task, ModalEvent, FrontmatterUpdates } from './types';

// ============================================================================
// State Definitions
// ============================================================================

export type ModalState =
	| { type: 'INITIALIZING' }
	| { type: 'ONBOARDING' }
	| { type: 'PROCESSING'; currentIndex: number; pendingChanges: FrontmatterUpdates; searchOriginIndex?: number }
	| { type: 'SELECTING_PROJECT' }
	| { type: 'CONFIRMING_BATCH'; selectedIndices: number[]; changes: FrontmatterUpdates }
	| { type: 'SAVING' }
	| { type: 'SYNC_CONFLICT'; externalChanges: FrontmatterUpdates; pendingChanges: FrontmatterUpdates }
	| { type: 'ERROR'; error: Error; recoverable: boolean }
	| { type: 'COMPLETE' }
	| { type: 'EMPTY_INBOX' }
	| { type: 'SHOWING_HELP'; previousState: ModalState }
	| {
		type: 'SEARCHING';
		previousState: ModalState & { type: 'PROCESSING' };
		query: string;
		filteredIndices: number[];
		selectedResultIndex: number;
	};

// ============================================================================
// State Machine Context
// ============================================================================

export interface StateMachineContext {
	tasks: Task[];
	state: ModalState;
	selectedBatchIndices: number[];
	visitedTaskIndices: number[]; // Track navigation history for B key
	stateHistory: ModalState[]; // Track state history for recovery
	deferredTaskIds: Set<string>; // Task IDs that have been deferred this session
	dismissedTaskIds: Set<string>; // Task IDs that have been dismissed (removed from session)
}

// ============================================================================
// State Machine
// ============================================================================

export class StateMachine {
	private context: StateMachineContext;
	private listeners: ((context: StateMachineContext) => void)[] = [];

	constructor() {
		this.context = {
			tasks: [],
			state: { type: 'INITIALIZING' },
			selectedBatchIndices: [],
			visitedTaskIndices: [],
			stateHistory: [],
			deferredTaskIds: new Set<string>(),
			dismissedTaskIds: new Set<string>(),
		};
	}

	/**
	 * Get a shallow copy of the context.
	 * WARNING: Returned context should be treated as READ-ONLY.
	 * Nested objects (tasks, state, deferredTaskIds, dismissedTaskIds) are references.
	 * Do not mutate the returned context - use send() to dispatch events instead.
	 */
	getContext(): StateMachineContext {
		return { ...this.context };
	}

	getState(): ModalState {
		return this.context.state;
	}

	getTasks(): Task[] {
		return this.context.tasks;
	}

	getCurrentTask(): Task | null {
		const state = this.context.state;
		if (state.type === 'PROCESSING') {
			return this.context.tasks[state.currentIndex] || null;
		}
		return null;
	}

	subscribe(listener: (context: StateMachineContext) => void): () => void {
		this.listeners.push(listener);
		return () => {
			this.listeners = this.listeners.filter(l => l !== listener);
		};
	}

	private notify(): void {
		const context = this.getContext();
		this.listeners.forEach(listener => listener(context));
	}

	private transition(newState: ModalState): void {
		// Save current state to history before transitioning (for recovery)
		// Don't save INITIALIZING or duplicate states
		if (this.context.state.type !== 'INITIALIZING') {
			this.context.stateHistory.push(this.context.state);

			// Limit history size to prevent memory bloat
			if (this.context.stateHistory.length > 50) {
				this.context.stateHistory.shift();
			}
		}

		this.context.state = newState;
		this.notify();
	}

	// ============================================================================
	// Event Handlers
	// ============================================================================

	send(event: ModalEvent): void {
		const currentState = this.context.state;

		switch (event.type) {
			case 'INITIALIZE':
				if (currentState.type === 'INITIALIZING') {
					// Stay in initializing, wait for tasks to load
				}
				break;

			case 'TASKS_LOADED':
				if (currentState.type === 'INITIALIZING') {
					this.context.tasks = event.tasks;
					if (event.tasks.length === 0) {
						this.transition({ type: 'EMPTY_INBOX' });
					} else {
						// Check if onboarding needed (handled by modal)
						this.transition({ type: 'ONBOARDING' });
					}
				}
				break;

			case 'NO_TASKS':
				if (currentState.type === 'INITIALIZING') {
					this.transition({ type: 'EMPTY_INBOX' });
				}
				break;

			case 'LOAD_ERROR':
				if (currentState.type === 'INITIALIZING') {
					this.transition({ type: 'ERROR', error: event.error, recoverable: false });
				}
				break;

			case 'COMPLETE_ONBOARDING':
				if (currentState.type === 'ONBOARDING') {
					this.transition({
						type: 'PROCESSING',
						currentIndex: 0,
						pendingChanges: {},
					});
				}
				break;

			case 'SKIP_ONBOARDING':
				if (currentState.type === 'ONBOARDING') {
					this.transition({
						type: 'PROCESSING',
						currentIndex: 0,
						pendingChanges: {},
					});
				}
				break;

			case 'ASSIGN_PROPERTY':
				if (currentState.type === 'PROCESSING') {
					const newChanges = { ...currentState.pendingChanges, [event.property]: event.value };
					this.transition({
						...currentState,
						pendingChanges: newChanges,
					});
				}
				break;

			case 'SAVE_AND_NEXT':
				if (currentState.type === 'PROCESSING') {
					this.transition({ type: 'SAVING' });
				}
				break;

			case 'SAVE_SUCCESS':
				if (currentState.type === 'SAVING') {
					const processingState = this.findPreviousProcessingState();
					if (processingState) {
						// Check if we're in a search detour - return to origin if so
						if (processingState.searchOriginIndex !== undefined) {
							// Returning from search detour to original position
							const returnIndex = processingState.searchOriginIndex;
							if (returnIndex >= this.context.tasks.length) {
								this.transition({ type: 'COMPLETE' });
							} else {
								this.transition({
									type: 'PROCESSING',
									currentIndex: returnIndex,
									pendingChanges: {},
									// Clear searchOriginIndex - we've returned
								});
							}
						} else {
							// Normal sequential processing
							const nextIndex = processingState.currentIndex + 1;
							if (nextIndex >= this.context.tasks.length) {
								this.transition({ type: 'COMPLETE' });
							} else {
								this.transition({
									type: 'PROCESSING',
									currentIndex: nextIndex,
									pendingChanges: {},
								});
							}
						}
					}
				}
				break;

			case 'SAVE_ERROR':
				if (currentState.type === 'SAVING') {
					this.transition({ type: 'ERROR', error: event.error, recoverable: true });
				}
				break;

			case 'DISMISS_TASK':
				if (currentState.type === 'PROCESSING') {
					const currentTask = this.context.tasks[currentState.currentIndex];
					if (currentTask) {
						// Track dismissed task (mutation happens before transition, notify() called via transition)
						this.context.dismissedTaskIds.add(currentTask.file.path);

						// Check for search detour before removing task
						const searchOriginIndex = currentState.searchOriginIndex;

						// Remove task from queue
						this.context.tasks = this.context.tasks.filter(
							(_, i) => i !== currentState.currentIndex
						);

						// Handle search detour return
						if (searchOriginIndex !== undefined) {
							// Adjust origin index if it was after the removed task
							const adjustedOrigin = searchOriginIndex > currentState.currentIndex
								? searchOriginIndex - 1
								: searchOriginIndex;

							if (adjustedOrigin >= this.context.tasks.length) {
								this.transition({ type: 'COMPLETE' });
							} else {
								this.transition({
									type: 'PROCESSING',
									currentIndex: adjustedOrigin,
									pendingChanges: {},
								});
							}
						} else {
							// Normal dismiss - stay at same index (next task slides into current position)
							if (currentState.currentIndex >= this.context.tasks.length) {
								this.transition({ type: 'COMPLETE' });
							} else {
								this.transition({
									type: 'PROCESSING',
									currentIndex: currentState.currentIndex,
									pendingChanges: {},
								});
							}
						}
					}
				}
				break;

			case 'DEFER_TASK':
				if (currentState.type === 'PROCESSING') {
					const currentTask = this.context.tasks[currentState.currentIndex];
					if (currentTask) {
						// Mark task as deferred (mutation happens before transition, notify() called via transition)
						this.context.deferredTaskIds.add(currentTask.file.path);

						// Check for search detour before moving task
						const searchOriginIndex = currentState.searchOriginIndex;

						// Move task to end of queue (mutation before transition)
						const deferredTask = this.context.tasks.splice(currentState.currentIndex, 1)[0];
						this.context.tasks.push(deferredTask);

						// Handle search detour return
						if (searchOriginIndex !== undefined) {
							// Adjust origin index if it was after the deferred task's original position
							const adjustedOrigin = searchOriginIndex > currentState.currentIndex
								? searchOriginIndex - 1
								: searchOriginIndex;

							if (adjustedOrigin >= this.context.tasks.length - 1) {
								this.transition({ type: 'COMPLETE' });
							} else {
								this.transition({
									type: 'PROCESSING',
									currentIndex: adjustedOrigin,
									pendingChanges: {},
								});
							}
						} else {
							// Normal defer - stay at same index (next task slides into current position)
							if (currentState.currentIndex >= this.context.tasks.length - 1) {
								// We've reached the deferred tasks
								this.transition({ type: 'COMPLETE' });
							} else {
								this.transition({
									type: 'PROCESSING',
									currentIndex: currentState.currentIndex,
									pendingChanges: {},
								});
							}
						}
					}
				}
				break;

			case 'TASK_DELETED':
				if (currentState.type === 'PROCESSING') {
					// Remove the current task from the array
					this.context.tasks = this.context.tasks.filter(
						(_, i) => i !== currentState.currentIndex
					);

					// Check if we have any tasks left
					if (this.context.tasks.length === 0) {
						this.transition({ type: 'EMPTY_INBOX' });
					} else {
						// Adjust index: stay at same position (next task slides into place)
						// or go to last task if we deleted the last one
						const newIndex = Math.min(
							currentState.currentIndex,
							this.context.tasks.length - 1
						);
						this.transition({
							type: 'PROCESSING',
							currentIndex: newIndex,
							pendingChanges: {},
						});
					}
				}
				break;

			case 'PREVIOUS_TASK':
				if (currentState.type === 'PROCESSING' && currentState.currentIndex > 0) {
					this.transition({
						type: 'PROCESSING',
						currentIndex: currentState.currentIndex - 1,
						pendingChanges: {},
					});
				}
				break;

			case 'GOTO_TASK':
				if (currentState.type === 'PROCESSING') {
					const { taskIndex } = event;

					// Validation
					if (taskIndex < 0 || taskIndex >= this.context.tasks.length) {
						break;
					}

					// Save current index to history before navigating
					if (!this.context.visitedTaskIndices.includes(currentState.currentIndex)) {
						this.context.visitedTaskIndices.push(currentState.currentIndex);
					}

					this.transition({
						type: 'PROCESSING',
						currentIndex: taskIndex,
						pendingChanges: {},
					});
				}
				break;

			case 'UNDO_PENDING_CHANGE':
				if (currentState.type === 'PROCESSING') {
					const { property } = event;
					const newChanges = { ...currentState.pendingChanges };
					delete newChanges[property];

					this.transition({
						...currentState,
						pendingChanges: newChanges,
					});
				}
				break;

			case 'SELECT_PROJECT':
				if (currentState.type === 'SELECTING_PROJECT') {
					const processingState = this.findPreviousProcessingState();
					if (processingState) {
						const newChanges = { ...processingState.pendingChanges, projects: [event.project] };
						this.transition({
							...processingState,
							pendingChanges: newChanges,
						});
					}
				}
				break;

			case 'CANCEL_PROJECT':
				if (currentState.type === 'SELECTING_PROJECT') {
					const processingState = this.findPreviousProcessingState();
					if (processingState) {
						this.transition(processingState);
					}
				}
				break;

			case 'SYNC_CONFLICT':
				if (currentState.type === 'SAVING') {
					const processingState = this.findPreviousProcessingState();
					this.transition({
						type: 'SYNC_CONFLICT',
						externalChanges: event.externalChanges,
						pendingChanges: processingState?.pendingChanges || {},
					});
				}
				break;

			case 'RESOLVE_CONFLICT':
				if (currentState.type === 'SYNC_CONFLICT') {
					const processingState = this.findPreviousProcessingState();
					if (event.resolution === 'dismiss' && processingState) {
						const nextIndex = processingState.currentIndex + 1;
						if (nextIndex >= this.context.tasks.length) {
							this.transition({ type: 'COMPLETE' });
						} else {
							this.transition({
								type: 'PROCESSING',
								currentIndex: nextIndex,
								pendingChanges: {},
							});
						}
					} else {
						// For reload, merge, overwrite - go back to saving
						this.transition({ type: 'SAVING' });
					}
				}
				break;

			case 'BATCH_SELECT':
				this.context.selectedBatchIndices = event.indices;
				this.notify();
				break;

			case 'BATCH_APPLY':
				if (currentState.type === 'PROCESSING' && this.context.selectedBatchIndices.length > 0) {
					this.transition({
						type: 'CONFIRMING_BATCH',
						selectedIndices: this.context.selectedBatchIndices,
						changes: currentState.pendingChanges,
					});
				}
				break;

			case 'CONFIRM_BATCH':
				if (currentState.type === 'CONFIRMING_BATCH') {
					this.transition({ type: 'SAVING' });
				}
				break;

			case 'CANCEL_BATCH':
				if (currentState.type === 'CONFIRMING_BATCH') {
					this.transition({
						type: 'PROCESSING',
						currentIndex: currentState.selectedIndices[0] || 0,
						pendingChanges: currentState.changes,
					});
				}
				break;

			case 'SHOW_HELP':
				if (currentState.type !== 'SHOWING_HELP') {
					this.transition({
						type: 'SHOWING_HELP',
						previousState: currentState,
					});
				}
				break;

			case 'HIDE_HELP':
				if (currentState.type === 'SHOWING_HELP') {
					this.transition(currentState.previousState);
				}
				break;

			case 'OPEN_SEARCH':
				if (currentState.type === 'PROCESSING') {
					// Initialize with all task indices
					const allIndices = this.context.tasks.map((_, i) => i);
					this.transition({
						type: 'SEARCHING',
						previousState: currentState,
						query: '',
						filteredIndices: allIndices,
						selectedResultIndex: 0,
					});
				}
				break;

			case 'CLOSE_SEARCH':
				if (currentState.type === 'SEARCHING') {
					this.transition(currentState.previousState);
				}
				break;

			case 'UPDATE_SEARCH_QUERY':
				if (currentState.type === 'SEARCHING') {
					const query = event.query.toLowerCase();
					const filteredIndices = query
						? this.context.tasks
							.map((task, index) => ({ task, index }))
							.filter(({ task }) => task.title.toLowerCase().includes(query))
							.map(({ index }) => index)
						: this.context.tasks.map((_, i) => i);

					this.transition({
						...currentState,
						query: event.query,
						filteredIndices,
						selectedResultIndex: 0, // Reset selection when query changes
					});
				}
				break;

			case 'SEARCH_NAVIGATE':
				if (currentState.type === 'SEARCHING' && currentState.filteredIndices.length > 0) {
					let newIndex = currentState.selectedResultIndex;
					if (event.direction === 'down') {
						newIndex = Math.min(
							currentState.selectedResultIndex + 1,
							currentState.filteredIndices.length - 1
						);
					} else {
						newIndex = Math.max(currentState.selectedResultIndex - 1, 0);
					}
					this.transition({
						...currentState,
						selectedResultIndex: newIndex,
					});
				}
				break;

			case 'SEARCH_SELECT':
				if (currentState.type === 'SEARCHING' && currentState.filteredIndices.length > 0) {
					// Use provided taskIndex if available, otherwise use selected result index
					const selectedTaskIndex = event.taskIndex !== undefined
						? event.taskIndex
						: currentState.filteredIndices[currentState.selectedResultIndex];

					// Track search origin for detour model - return here after processing
					// Only set searchOriginIndex if we're jumping to a different task
					const originIndex = currentState.previousState.currentIndex;
					this.transition({
						type: 'PROCESSING',
						currentIndex: selectedTaskIndex,
						pendingChanges: currentState.previousState.pendingChanges,
						searchOriginIndex: selectedTaskIndex !== originIndex ? originIndex : undefined,
					});
				}
				break;

			case 'EXIT':
				// Exit is handled by the modal closing
				break;
		}
	}

	// Find the last PROCESSING state for recovery after operations
	private findPreviousProcessingState(): (ModalState & { type: 'PROCESSING' }) | null {
		// Check current state first
		if (this.context.state.type === 'PROCESSING') {
			return this.context.state;
		}

		// Look back through state history to find the last PROCESSING state
		const previousProcessing = [...this.context.stateHistory]
			.reverse()
			.find(s => s.type === 'PROCESSING') as (ModalState & { type: 'PROCESSING' }) | undefined;

		if (previousProcessing) {
			return previousProcessing;
		}

		// Fallback if no history (shouldn't happen in normal flow)
		return {
			type: 'PROCESSING',
			currentIndex: 0,
			pendingChanges: {},
		};
	}

	// ============================================================================
	// State Queries
	// ============================================================================

	isProcessing(): boolean {
		return this.context.state.type === 'PROCESSING';
	}

	canGoBack(): boolean {
		const state = this.context.state;
		return state.type === 'PROCESSING' && state.currentIndex > 0;
	}

	canGoForward(): boolean {
		const state = this.context.state;
		return state.type === 'PROCESSING' && state.currentIndex < this.context.tasks.length - 1;
	}

	getProgress(): { current: number; total: number; percentage: number } {
		const state = this.context.state;
		const total = this.context.tasks.length;
		let current = 0;

		if (state.type === 'PROCESSING') {
			current = state.currentIndex;
		} else if (state.type === 'COMPLETE') {
			current = total;
		}

		return {
			current,
			total,
			percentage: total > 0 ? Math.round((current / total) * 100) : 0,
		};
	}

	getPendingChanges(): FrontmatterUpdates {
		const state = this.context.state;
		if (state.type === 'PROCESSING') {
			return state.pendingChanges;
		}
		return {};
	}

	isTaskDeferred(taskPath: string): boolean {
		return this.context.deferredTaskIds.has(taskPath);
	}

	isCurrentTaskDeferred(): boolean {
		const task = this.getCurrentTask();
		if (!task) return false;
		return this.isTaskDeferred(task.file.path);
	}

	getDeferredTaskCount(): number {
		return this.context.deferredTaskIds.size;
	}

	getDismissedTaskCount(): number {
		return this.context.dismissedTaskIds.size;
	}
}
