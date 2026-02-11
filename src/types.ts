import { TFile } from 'obsidian';

// ============================================================================
// Property Value Types
// ============================================================================

export type TimeframeValue = 'this-week' | 'next-2-weeks' | 'next-30-days' | 'someday';
export type EffortValue = 'trivial' | 'light' | 'focused' | 'deep';

export interface TimeframeOption {
	value: TimeframeValue;
	key: string;
	label: string;
	description: string;
}

export interface EffortOption {
	value: EffortValue;
	key: string;
	label: string;
	description: string;
}

// Default property options
export const TIMEFRAME_OPTIONS: TimeframeOption[] = [
	{ value: 'this-week', key: 'A', label: 'Active', description: 'This week' },
	{ value: 'next-2-weeks', key: 'S', label: 'Soon', description: 'Next 2 weeks' },
	{ value: 'next-30-days', key: 'L', label: 'Later', description: 'When I have time' },
	{ value: 'someday', key: 'X', label: 'Someday', description: 'No specific timeline' },
];

export const EFFORT_OPTIONS: EffortOption[] = [
	{ value: 'trivial', key: 'T', label: 'Trivial', description: '< 5 minutes' },
	{ value: 'light', key: 'I', label: 'Light', description: '15-30 minutes' },
	{ value: 'focused', key: 'F', label: 'Focused', description: '1-2 hours' },
	{ value: 'deep', key: 'D', label: 'Deep', description: 'Half day or more' },
];

// Property templates for common use cases (can be added as custom properties)
export const PROPERTY_TEMPLATES = {
	PRIORITY: {
		id: 'priority',
		label: 'Priority',
		type: 'select' as const,
		frontmatterKey: 'priority',
		required: false,
		visible: true,
		order: 10,
		helpText: 'Task priority level',
		options: [
			{ id: 'high', value: 'high', label: 'High', description: 'Urgent and important', shortcutKey: 'H' },
			{ id: 'medium', value: 'medium', label: 'Medium', description: 'Important but not urgent', shortcutKey: 'R' },
			{ id: 'low', value: 'low', label: 'Low', description: 'Nice to have', shortcutKey: 'W' },
		],
	},
	STATUS: {
		id: 'status',
		label: 'Status',
		type: 'select' as const,
		frontmatterKey: 'status',
		required: false,
		visible: true,
		order: 11,
		helpText: 'Current task status',
		options: [
			{ id: 'todo', value: 'todo', label: 'To Do', description: 'Not started', shortcutKey: 'N' },
			{ id: 'in-progress', value: 'in-progress', label: 'In Progress', description: 'Currently working', shortcutKey: 'G' },
			{ id: 'blocked', value: 'blocked', label: 'Blocked', description: 'Waiting on something', shortcutKey: 'K' },
			{ id: 'done', value: 'done', label: 'Done', description: 'Completed', shortcutKey: 'O' },
		],
	},
	DUE_DATE: {
		id: 'due_date',
		label: 'Due Date',
		type: 'date' as const,
		frontmatterKey: 'date_due',
		shortcutKey: 'Q',
		required: false,
		visible: true,
		order: 12,
		helpText: 'When this task is due',
		format: 'YYYY-MM-DD' as const,
	},
};

// ============================================================================
// Task Types
// ============================================================================

export interface TaskProperties {
	timeframe?: TimeframeValue;
	effort?: EffortValue;
	projects?: string[];
	source?: string;
	status?: string;
	priority?: string;
	date_created?: string;
	date_modified?: string;
	date_due?: string;
	date_scheduled?: string;
	tags?: string[];
}

export interface Task {
	file: TFile;
	title: string;
	properties: TaskProperties;
	mtime: number; // For optimistic locking
}

// ============================================================================
// Session Types
// ============================================================================

export interface SessionStats {
	startTime: number;
	tasksProcessed: number;
	tasksDismissed: number;
	propertyChanges: PropertyChangeCount[];
}

export interface PropertyChangeCount {
	property: string;
	value: string;
	count: number;
}

// ============================================================================
// Undo Types
// ============================================================================

export interface UndoEntry {
	timestamp: number;
	filePath: string;
	property: string;
	oldValue: any;
	newValue: any;
	mtime: number;
}

export interface BatchUndoEntry {
	timestamp: number;
	entries: UndoEntry[];
	description: string;
}

export interface TaskEditHistory {
	past: FrontmatterUpdates[];   // Previous states (for undo)
	present: FrontmatterUpdates;  // Current pending changes
	future: FrontmatterUpdates[]; // States after undo (for redo)
}

// ============================================================================
// Write Queue Types
// ============================================================================

export interface WriteOperation {
	file: TFile;
	updates: FrontmatterUpdates;
	expectedMtime: number;
	resolve: (value: void) => void;
	reject: (reason: Error) => void;
}

export interface FrontmatterUpdates {
	[key: string]: any;
}

// ============================================================================
// Undo State Types
// ============================================================================

export interface UndoState {
	action: 'dismiss' | 'defer' | 'archive';
	task: Task;
	originalIndex: number;
	pendingChanges: FrontmatterUpdates;
	timestamp: number;
}

// ============================================================================
// Settings Property Definition Types (Discriminated Unions)
// ============================================================================

export interface PropertyOption {
	id: string;           // Internal identifier (e.g., 'high', 'this-week')
	value: string;        // Value written to frontmatter
	label: string;        // Display text
	description?: string; // Tooltip text
	shortcutKey: string;  // Keyboard shortcut (single uppercase letter or F1-F12)
}

export interface BasePropertyDefinition {
	id: string;           // Property identifier (e.g., 'timeframe', 'effort', 'priority')
	label: string;        // Display name
	required: boolean;    // Include in inbox filter (task missing this property)
	visible: boolean;     // Show in processing view
	frontmatterKey: string; // YAML property name
	order: number;        // Display order (lower = earlier)
	helpText?: string;    // Tooltip or help description
}

export interface SelectPropertyDefinition extends BasePropertyDefinition {
	type: 'select';
	options: PropertyOption[];  // Available choices
	defaultValue?: string;      // Default value for quick-triage mode
}

export interface TextPropertyDefinition extends BasePropertyDefinition {
	type: 'text';
	shortcutKey: string;   // Key to trigger text input
	placeholder?: string;  // Input placeholder text
	maxLength?: number;    // Maximum character length
}

export interface DatePropertyDefinition extends BasePropertyDefinition {
	type: 'date';
	shortcutKey: string;      // Key to open date picker
	format?: 'YYYY-MM-DD' | 'MM/DD/YYYY';  // Date format
}

export interface MultiselectPropertyDefinition extends BasePropertyDefinition {
	type: 'multiselect';
	options: PropertyOption[];  // Available choices
	maxSelections?: number;     // Maximum number of selections (undefined = unlimited)
}

// Discriminated union for type-safe property definitions
export type PropertyDefinition =
	| SelectPropertyDefinition
	| TextPropertyDefinition
	| DatePropertyDefinition
	| MultiselectPropertyDefinition;

// Type guards for property definitions
export function isSelectProperty(prop: PropertyDefinition): prop is SelectPropertyDefinition {
	return prop.type === 'select';
}

export function isTextProperty(prop: PropertyDefinition): prop is TextPropertyDefinition {
	return prop.type === 'text';
}

export function isDateProperty(prop: PropertyDefinition): prop is DatePropertyDefinition {
	return prop.type === 'date';
}

export function isMultiselectProperty(prop: PropertyDefinition): prop is MultiselectPropertyDefinition {
	return prop.type === 'multiselect';
}

// ============================================================================
// Validation Types
// ============================================================================

export interface ValidationError {
	property: string;
	field: string;
	message: string;
	severity: 'error' | 'warning';
}

export interface ValidationWarning {
	message: string;
	severity: 'warning';
}

export interface ValidationResult {
	valid: boolean;
	errors: ValidationError[];
	warnings: ValidationWarning[];
}

// ============================================================================
// Settings Types
// ============================================================================

export interface TaskProcessorSettings {
	propertyDefinitions: PropertyDefinition[];

	// Global shortcuts (not tied to specific properties)
	globalShortcuts: {
		saveAndNext: string;       // Default: 'Enter'
		dismiss: string;           // Default: 'Tab' or 'N'
		undo: string;              // Default: 'Cmd+Z' / 'Ctrl+Z'
		showHelp: string;          // Default: '?'
		togglePreview: string;     // Default: 'M'
		archive: string;           // Default: '#'
		delete: string;            // Default: 'Cmd+Backspace'
		search: string;            // Default: 'Cmd+F'
	};

	// Behavior
	autoAdvanceOnComplete: boolean;
	showSessionSummary: boolean;

	// Confirmation dialogs
	confirmations: {
		defer: boolean;
		dismiss: boolean;
		archive: boolean;
		endSession: boolean;
		delete: boolean;
	};

	// Onboarding
	hasCompletedOnboarding: boolean;
	showTutorialHints: boolean;

	// Undo persistence
	maxUndoEntries: number;
	undoRetentionHours: number;

	// Display settings
	dueDateKey: string;           // Frontmatter key for due date (default: 'due')
	hiddenTags: string[];         // Tags to exclude from metadata display

	// UI state
	expandedSettingsSections: string[]; // Track which settings sections are expanded
}

// Default property definitions
export const DEFAULT_PROPERTY_DEFINITIONS: PropertyDefinition[] = [
	{
		id: 'timeframe',
		label: 'Timeframe',
		type: 'select',
		frontmatterKey: 'timeframe',
		required: true,
		visible: true,
		order: 1,
		helpText: 'When will you work on this?',
		defaultValue: 'this-week',
		options: [
			{ id: 'this-week', value: 'this-week', label: 'Active', description: 'This week', shortcutKey: 'A' },
			{ id: 'next-2-weeks', value: 'next-2-weeks', label: 'Soon', description: 'Next 2 weeks', shortcutKey: 'S' },
			{ id: 'next-30-days', value: 'next-30-days', label: 'Later', description: 'When I have time', shortcutKey: 'L' },
			{ id: 'someday', value: 'someday', label: 'Someday', description: 'No specific timeline', shortcutKey: 'X' },
		],
	},
	{
		id: 'effort',
		label: 'Effort',
		type: 'select',
		frontmatterKey: 'effort',
		required: true,
		visible: true,
		order: 2,
		helpText: 'How much focus does this require?',
		defaultValue: 'light',
		options: [
			{ id: 'trivial', value: 'trivial', label: 'Trivial', description: '< 5 minutes', shortcutKey: 'T' },
			{ id: 'light', value: 'light', label: 'Light', description: '15-30 minutes', shortcutKey: 'I' },
			{ id: 'focused', value: 'focused', label: 'Focused', description: '1-2 hours', shortcutKey: 'F' },
			{ id: 'deep', value: 'deep', label: 'Deep', description: 'Half day or more', shortcutKey: 'D' },
		],
	},
	{
		id: 'project',
		label: 'Project',
		type: 'text',
		frontmatterKey: 'projects',
		shortcutKey: 'P',
		required: true,
		visible: true,
		order: 3,
		helpText: 'Which project does this belong to?',
		placeholder: 'Type to search projects...',
	},
	{
		id: 'source',
		label: 'Source',
		type: 'text',
		frontmatterKey: 'source',
		shortcutKey: 'U',
		required: false,
		visible: true,
		order: 4,
		helpText: 'Where did this task come from? (URL, person, etc.)',
		placeholder: 'Enter source URL or description...',
	},
];

// Default settings
export const DEFAULT_SETTINGS: TaskProcessorSettings = {
	propertyDefinitions: DEFAULT_PROPERTY_DEFINITIONS,

	globalShortcuts: {
		saveAndNext: 'Enter',
		dismiss: 'Tab',
		undo: 'Mod+Z',  // Mod = Cmd on Mac, Ctrl on Windows/Linux
		showHelp: '?',
		togglePreview: 'M',
		archive: '#',
		delete: 'Mod+Backspace',
		search: 'Mod+F',
	},

	// Behavior
	autoAdvanceOnComplete: false,
	showSessionSummary: true,

	// Confirmation dialogs (all default to ON for safety)
	confirmations: {
		defer: true,
		dismiss: true,
		archive: true,
		endSession: true,
		delete: true,
	},

	// Onboarding
	hasCompletedOnboarding: false,
	showTutorialHints: true,

	// Undo persistence
	maxUndoEntries: 100,
	undoRetentionHours: 24,

	// Display settings
	dueDateKey: '',
	hiddenTags: [],

	// UI state
	expandedSettingsSections: ['task-filter', 'property-definitions'], // Task Filter and Property Definitions expanded by default
};


// ============================================================================
// Event Types
// ============================================================================

export type ModalEvent =
	| { type: 'INITIALIZE' }
	| { type: 'TASKS_LOADED'; tasks: Task[] }
	| { type: 'NO_TASKS' }
	| { type: 'LOAD_ERROR'; error: Error }
	| { type: 'COMPLETE_ONBOARDING' }
	| { type: 'SKIP_ONBOARDING' }
	| { type: 'ASSIGN_PROPERTY'; property: string; value: any }
	| { type: 'SAVE_AND_NEXT' }
	| { type: 'DISMISS_TASK' }
	| { type: 'DEFER_TASK' }
	| { type: 'TASK_DELETED' }
	| { type: 'PREVIOUS_TASK' }
	| { type: 'GOTO_TASK'; taskIndex: number }
	| { type: 'UNDO' }
	| { type: 'UNDO_PENDING_CHANGE'; property: string }
	| { type: 'SELECT_PROJECT'; project: string }
	| { type: 'CANCEL_PROJECT' }
	| { type: 'BATCH_SELECT'; indices: number[] }
	| { type: 'BATCH_APPLY' }
	| { type: 'CONFIRM_BATCH' }
	| { type: 'CANCEL_BATCH' }
	| { type: 'SAVE_SUCCESS' }
	| { type: 'SAVE_ERROR'; error: Error }
	| { type: 'SYNC_CONFLICT'; externalChanges: FrontmatterUpdates }
	| { type: 'RESOLVE_CONFLICT'; resolution: 'reload' | 'merge' | 'overwrite' | 'dismiss' }
	| { type: 'EXIT' }
	| { type: 'SHOW_HELP' }
	| { type: 'HIDE_HELP' }
	| { type: 'OPEN_SEARCH' }
	| { type: 'CLOSE_SEARCH' }
	| { type: 'UPDATE_SEARCH_QUERY'; query: string }
	| { type: 'SEARCH_NAVIGATE'; direction: 'up' | 'down' }
	| { type: 'SEARCH_SELECT'; taskIndex?: number };
