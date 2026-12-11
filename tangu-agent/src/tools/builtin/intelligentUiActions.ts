/**
 * Card actions beyond send-now / copy / open (#1086 03b): compose (fill the user's message box) and one host-registered
 * domain command, todo.add (save checklist items as the user's to-dos).
 *
 * The client runs both; the engine only decides whether the model is told about them and whether a document may carry them.
 * Clients that do not announce the capability never get these kinds (the tool rejects them), so a released client never has
 * to draw a button it does not know. The client announces it only where it can run todo.add (desktop today).
 *
 * todo.add writes through the same calendar store the To-do list's quick add uses, with row ids derived from the card action
 * and item, so a double click, a retry after a timeout or a second device adds nothing twice. It creates plain to-dos the
 * user could have typed themselves: no automation, nothing for the approval gate (manage_schedule's auto entries stay there).
 */
import type { ToolContext } from '../toolTypes.js'

export const INTELLIGENT_UI_ACTIONS_CAPABILITY = 'intelligent-ui-actions.v1'

/** The client takes compose and command actions. Callers check the native gate (intelligentUiEnabledFor) themselves. */
export function uiActionsAnnounced(ctx: Pick<ToolContext, 'clientCapabilities'>): boolean {
  return !!ctx.clientCapabilities?.includes(INTELLIGENT_UI_ACTIONS_CAPABILITY)
}

/** Pushed right after the native Intelligent UI section, only for clients that announce the capability. */
export const INTELLIGENT_UI_ACTIONS_SECTION = `## Card actions
This client takes two more action kinds in an actions block. With them, "generated checklists are
local to this message" no longer holds for a checklist that carries a todo.add button.
- {id,label,kind:"command",command:"todo.add",checklist:checklistBlockId,items?:"remaining"|"all",date?:"YYYY-MM-DD"}:
  a button that saves that checklist's items as to-dos in the user's own calendar when the user presses
  it. items "remaining" (default) skips ticked items; date is the day they are due (today if omitted).
  When the user wants to keep, save or add a plan's tasks to their to-dos or calendar, this button is
  how: put it in the same document, in an actions block after that checklist, labelled with what it
  saves (e.g. "Add the remaining tasks to my to-dos"). The host adds no save control of its own (only
  copy, reset and progress): without this action there is nothing to press. With several checklists
  (one per day, say), give each one its own todo.add, e.g. right after checklist "day1":
  {"id":"save-day1","kind":"actions","items":[{"id":"todo-day1","label":"Add day 1 to my to-dos","kind":"command","command":"todo.add","checklist":"day1"}]}
  Never tell the user about a save button the document does not contain. Do not say it cannot be done,
  and do not ask the user to tell you later. Offer it unasked only on a plan or task list worth keeping, once per checklist.
  It runs only when the user presses it and you are not told that it ran: never say the tasks are saved.
- {id,label,kind:"compose",prompt}: puts the prompt in the user's message box to edit and send. Use it
  when the user should add details first (e.g. which day, what changed); kind:"model" sends at once.`
