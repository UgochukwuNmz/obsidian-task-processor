import {
	ValidationResult,
	ValidationError,
	ValidationWarning,
} from './types';

/**
 * Validator for TaskProcessor settings configurations.
 * Ensures property definitions don't have conflicts and meet requirements.
 */
export class SettingsValidator {
	/**
	 * Validates complete settings structure.
	 * Checks for:
	 * - Duplicate frontmatter keys
	 * - Duplicate keyboard shortcuts
	 * - System shortcut conflicts
	 * - Empty options in select/multiselect types
	 * - Performance warnings
	 */
	validateSettings(settings: any): ValidationResult {
		const errors: ValidationError[] = [];
		const warnings: ValidationWarning[] = [];

		// Ensure settings has required structure
		if (!settings || typeof settings !== 'object') {
			errors.push({
				property: 'settings',
				field: 'root',
				message: 'Settings must be an object',
				severity: 'error',
			});
			return { valid: false, errors, warnings };
		}

		if (!Array.isArray(settings.propertyDefinitions)) {
			errors.push({
				property: 'settings',
				field: 'propertyDefinitions',
				message: 'propertyDefinitions must be an array',
				severity: 'error',
			});
			return { valid: false, errors, warnings };
		}

		// Check for duplicate frontmatter keys
		const frontmatterKeys = new Set<string>();
		for (const prop of settings.propertyDefinitions) {
			if (!prop.frontmatterKey) {
				errors.push({
					property: prop.id || 'unknown',
					field: 'frontmatterKey',
					message: 'Property missing frontmatterKey',
					severity: 'error',
				});
				continue;
			}

			if (frontmatterKeys.has(prop.frontmatterKey)) {
				errors.push({
					property: prop.id,
					field: 'frontmatterKey',
					message: `Duplicate frontmatter key: ${prop.frontmatterKey}`,
					severity: 'error',
				});
			}
			frontmatterKeys.add(prop.frontmatterKey);

			// Validate frontmatter key format
			const fmValidation = this.validateFrontmatterKey(prop.frontmatterKey);
			if (!fmValidation.valid) {
				errors.push({
					property: prop.id,
					field: 'frontmatterKey',
					message: fmValidation.error!,
					severity: 'error',
				});
			}
		}

		// Check for duplicate shortcuts
		const shortcuts = new Map<string, string>();
		for (const prop of settings.propertyDefinitions) {
			if (prop.type === 'select' || prop.type === 'multiselect') {
				if (!Array.isArray(prop.options) || prop.options.length === 0) {
					errors.push({
						property: prop.id,
						field: 'options',
						message: `${prop.type} property requires at least 1 option`,
						severity: 'error',
					});
					continue;
				}

				for (const option of prop.options) {
					if (!option.shortcutKey) {
						errors.push({
							property: prop.id,
							field: 'shortcutKey',
							message: `Option ${option.id} missing shortcutKey`,
							severity: 'error',
						});
						continue;
					}

					const existing = shortcuts.get(option.shortcutKey);
					if (existing) {
						errors.push({
							property: prop.id,
							field: 'shortcutKey',
							message: `Key '${option.shortcutKey}' conflicts with ${existing}`,
							severity: 'error',
						});
					}
					shortcuts.set(option.shortcutKey, `${prop.id}.${option.id}`);

					// Validate shortcut key format
					const scValidation = this.validateShortcutKey(option.shortcutKey);
					if (!scValidation.valid) {
						errors.push({
							property: prop.id,
							field: 'shortcutKey',
							message: scValidation.error!,
							severity: 'error',
						});
					}
				}
			} else if ('shortcutKey' in prop && prop.shortcutKey) {
				const existing = shortcuts.get(prop.shortcutKey);
				if (existing) {
					errors.push({
						property: prop.id,
						field: 'shortcutKey',
						message: `Key '${prop.shortcutKey}' conflicts with ${existing}`,
						severity: 'error',
					});
				}
				shortcuts.set(prop.shortcutKey, prop.id);

				// Validate shortcut key format
				const scValidation = this.validateShortcutKey(prop.shortcutKey);
				if (!scValidation.valid) {
					errors.push({
						property: prop.id,
						field: 'shortcutKey',
						message: scValidation.error!,
						severity: 'error',
					});
				}
			}
		}

		// Check for system shortcut conflicts
		const systemKeys = ['Enter', 'Tab', 'Escape', 'Space', 'Backspace'];
		for (const [key, propId] of shortcuts.entries()) {
			if (systemKeys.includes(key)) {
				errors.push({
					property: propId,
					field: 'shortcutKey',
					message: `Cannot use system key: ${key}`,
					severity: 'error',
				});
			}
		}

		// Check for at least one required property
		const hasRequired = settings.propertyDefinitions.some((p: any) => p.required);
		if (!hasRequired) {
			warnings.push({
				message: 'No required properties - inbox will show all tasks',
				severity: 'warning',
			});
		}

		// Performance warning for too many properties
		if (settings.propertyDefinitions.length > 15) {
			warnings.push({
				message: `${settings.propertyDefinitions.length} properties may impact performance (recommended max: 15)`,
				severity: 'warning',
			});
		}

		return {
			valid: errors.length === 0,
			errors,
			warnings,
		};
	}

	/**
	 * Validates frontmatter key format.
	 * Must be lowercase, start with letter, contain only letters/numbers/underscores.
	 * Cannot be reserved Obsidian property.
	 */
	validateFrontmatterKey(key: string): { valid: boolean; error?: string } {
		// Must be lowercase, start with letter, contain only letters/numbers/underscores
		const regex = /^[a-z][a-z0-9_]*$/;
		if (!regex.test(key)) {
			return {
				valid: false,
				error: 'Use lowercase letters, numbers, underscores (must start with letter)',
			};
		}

		// Check reserved Obsidian properties
		const reserved = ['tags', 'aliases', 'cssclass', 'publish', 'permalink'];
		if (reserved.includes(key)) {
			return {
				valid: false,
				error: `'${key}' is reserved by Obsidian`,
			};
		}

		return { valid: true };
	}

	/**
	 * Validates keyboard shortcut format.
	 * Must be single uppercase letter or function key.
	 */
	validateShortcutKey(key: string): { valid: boolean; error?: string } {
		// Must be single uppercase letter or function key
		const regex = /^([A-Z]|F[1-9]|F1[0-2])$/;
		if (!regex.test(key)) {
			return {
				valid: false,
				error: 'Use single uppercase letter (A-Z) or function key (F1-F12)',
			};
		}

		return { valid: true };
	}
}
