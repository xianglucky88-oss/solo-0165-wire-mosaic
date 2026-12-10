import { output } from './events.js';

const FLAG_ALIASES = [
  'duplicateKeyWarnings',
  'warnDuplicateKeys',
  'duplicateKeyWarning',
  'duplicateWarnings',
  'warnOnDuplicateKeys',
  'duplicateKeyAlerts',
  'detectDuplicateKeys',
  'monitorDuplicateKeys',
  'duplicateKeys',
  'duplicateKey',
];

const CALLBACK_ALIASES = ['onWarning', 'onDuplicateKey', 'onDuplicateKeyWarning', 'onDuplicateKeys'];

function nestedEnabled(container) {
  if (!container || typeof container !== 'object') return false;
  return container.duplicateKeys === true
    || container.duplicateKeyWarnings === true
    || container.duplicateKey === true
    || container.enabled === true;
}

/**
 * Resolve the opt-in duplicate-key warning configuration from ToolStream
 * options. The canonical switch is `duplicateKeyWarnings: true`; the other
 * spellings are accepted as compatibility aliases. Supplying a warning
 * callback also enables the watcher.
 */
export function resolveWarningOptions(options = {}, extraCallback) {
  let enabled = FLAG_ALIASES.some((key) => options[key] === true);
  if (!enabled && options.warnings === true) enabled = true;
  if (!enabled && options.warning === true) enabled = true;
  if (!enabled && nestedEnabled(options.warnings)) enabled = true;
  if (!enabled && nestedEnabled(options.warning)) enabled = true;
  let onWarning = typeof extraCallback === 'function' ? extraCallback : null;
  if (!onWarning) {
    for (const key of CALLBACK_ALIASES) {
      if (typeof options[key] === 'function') { onWarning = options[key]; break; }
    }
  }
  if (onWarning) enabled = true;
  return Object.freeze({ duplicateKeys: enabled, onWarning });
}

/**
 * Build the frozen warning event delivered through the regular event callback.
 * `warning.first`/`warning.second` are `{ start, end }` UTF-8 byte ranges of
 * the two key tokens in the reassembled argument stream.
 */
export function duplicateKeyWarningEvent(seq, call, warning) {
  const first = Object.freeze({ ...warning.first });
  const second = Object.freeze({ ...warning.second });
  return output('duplicate-key', seq, {
    id: call.id,
    tool: call.name,
    code: 'DUPLICATE_KEY',
    key: warning.key,
    first,
    second,
    ranges: Object.freeze([first, second]),
    occurrences: Object.freeze([first, second]),
  });
}
