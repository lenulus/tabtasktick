/**
 * What all dialogs of the dashboard have in common: they are announced as dialogs, take the focus
 * while they are open, give it back afterwards, and close with Escape.
 */

/** Dialogs that are open, the top one last: { element, onDismiss, previousFocus } */
const openDialogs = [];

const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Shows an element with the class "modal" as a dialog
 *
 * @param {HTMLElement} element - The dialog with its backdrop
 * @param {Function} onDismiss - Called when the user presses Escape. Has to call closeDialog
 */
export function openDialog(element, onDismiss) {
  element.classList.add('show');
  if (openDialogs.some(dialog => dialog.element === element)) return;

  const heading = element.querySelector('h2, h3');
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-modal', 'true');
  if (heading) {
    heading.id ||= `${element.id || 'dialog'}-heading`;
    element.setAttribute('aria-labelledby', heading.id);
  }

  openDialogs.push({ element, onDismiss, previousFocus: document.activeElement });
  const focusable = getFocusable(element);
  const first = focusable.find(item => !item.matches('.close-btn, .modal-close')) || focusable[0];
  first?.focus({ preventScroll: true }); // It can be the button below a long text, which starts at the top
}

/** Hides a dialog and gives the focus back to where it was */
export function closeDialog(element) {
  element.classList.remove('show');

  const index = openDialogs.findIndex(dialog => dialog.element === element);
  if (index === -1) return;
  const [{ previousFocus }] = openDialogs.splice(index, 1);
  if (previousFocus?.isConnected) previousFocus.focus();
}

/** Whether a dialog is open, in which case the keyboard shortcuts of the page do not apply */
export function isDialogOpen() {
  return openDialogs.length > 0 || document.querySelector('.snooze-modal') !== null;
}

function getFocusable(element) {
  return [...element.querySelectorAll(FOCUSABLE)].filter(item => !item.disabled && item.offsetParent !== null);
}

document.addEventListener('keydown', (e) => {
  const dialog = openDialogs.at(-1);
  if (!dialog) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation(); // One key press closes one dialog, and clears no search or selection below it
    dialog.onDismiss();
  } else if (e.key === 'Tab') {
    const items = getFocusable(dialog.element);
    const isInside = dialog.element.contains(document.activeElement);
    const isAtEnd = document.activeElement === (e.shiftKey ? items[0] : items.at(-1));
    if (items.length > 0 && (isAtEnd || !isInside)) {
      e.preventDefault();
      (e.shiftKey ? items.at(-1) : items[0]).focus();
    }
  }
}, true);
