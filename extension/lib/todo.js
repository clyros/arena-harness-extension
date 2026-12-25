// The task list the model keeps for itself: it writes the whole list each time, one task to a line, and the
// page shows it above the composer for as long as the chat is open.
//
//   [x] done
//   [~] being worked on
//   [ ] still to do
(function (root) {
  'use strict';

  const MAX_TASKS = 30;
  const MAX_TASK_CHARS = 200;
  const DONE = new Set(['x', '✓', '✔', 'v']);
  const ACTIVE = new Set(['~', '>', '-', '*', '/']);
  // A line starts with an optional list bullet or number, then a box such as [x], then the text.
  const BOX = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?\[\s*([^\]]?)\s*\]\s*(.*)$/;
  // One line can hold the whole list: `[x] a; [~] b; [ ] c`. A one-tag-per-line site rule pushed
  // the model into exactly that shape (measured 2026-12-01), and reading it as ONE done task made the card say
  // "Tasks 1/1" and the saved answer say "1 of 1 done. Every task is done." — which then blocked every later call
  // with the done note. A `;` only splits when a box follows it, so `Fix the parser; add tests` stays one task.
  const BOX_SPLIT = /\s*;\s*(?=\[\s*[xX✓✔v~>*\/-]?\s*\]\s*\S)/;

  function statusOf(mark) {
    const lower = mark.toLowerCase();
    if (DONE.has(lower)) return 'done';
    if (ACTIVE.has(lower)) return 'active';
    return 'pending';
  }

  // The tasks in `text`, in order. Only a boxed line is a task, so an answer's own prose cannot turn into cards;
  // blank lines are skipped. Anything past the limits is cut rather than refused, so a long list still shows.
  function parseTodos(text) {
    const tasks = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      // A line that does not open with a box is prose, and stays prose: splitting it would read half a sentence as
      // a task ("Here is the list: [x] a" used to leave only the tail).
      if (!BOX.test(line)) continue;
      for (const piece of line.split(BOX_SPLIT)) {
        const boxed = BOX.exec(piece);
        if (!boxed) continue;
        const label = boxed[2];
        const clean = label.trim().slice(0, MAX_TASK_CHARS);
        if (!clean) continue;
        tasks.push({ text: clean, status: statusOf(boxed[1]) });
        if (tasks.length >= MAX_TASKS) break;
      }
      if (tasks.length >= MAX_TASKS) break;
    }
    // Only one task is being worked on at a time: the first one keeps the mark.
    let seen = false;
    for (const task of tasks) {
      if (task.status !== 'active') continue;
      if (seen) task.status = 'pending';
      seen = true;
    }
    return tasks;
  }

  function countDone(tasks) {
    return tasks.filter((task) => task.status === 'done').length;
  }

  // What the model is told once the list is saved.
  function describeSaved(tasks) {
    if (!tasks.length) return 'The task list is now empty.';
    const done = countDone(tasks);
    const active = tasks.find((task) => task.status === 'active');
    const rest = done === tasks.length ? 'Every task is done.' : active ? `Working on: ${active.text}` : 'No task is marked as being worked on.';
    return `Task list saved: ${done} of ${tasks.length} done. ${rest}`;
  }

  function openTasks(tasks) {
    return tasks.filter((task) => task.status !== 'done');
  }

  // What the model is told when its reply ended without a tag while the list still has open tasks: the open tasks,
  // and the two ways out. Written as the result of a todo call, so the chat hides it like any other result.
  function describeNudge(tasks) {
    const open = openTasks(tasks);
    const mark = { active: '[~]', pending: '[ ]' };
    const lines = open.map((task) => `${mark[task.status] || '[ ]'} ${task.text}`);
    return [
      `Your last reply ended without a tag, so nothing was done after it, but the task list is not finished (${countDone(tasks)} of ${tasks.length} done).`,
      'Open tasks:',
      ...lines,
      'If the work is not finished, carry on with the next open task now by writing the tag itself in your reply, outside any code fence, as in <dsx:read path="file"></dsx:read>. Describing the call in prose does nothing: it does not run.',
      'If you are waiting for the user, or the rest is done or cannot be done, update the task list to say so and answer in plain text.',
    ].join('\n');
  }

  // The short title of the card in the chat.
  function titleOf(tasks) {
    return tasks.length ? `Tasks ${countDone(tasks)}/${tasks.length}` : 'Tasks cleared';
  }

  // A model that is reminded mid-task may write only what is left. Keep omitted completed tasks as history, but
  // drop omitted active/pending tasks: retaining those leaves ghost work open and can trigger the same nudge forever.
  // Tasks that remain are matched by text and keep their place; an empty list clears everything.
  function mergeTasks(previous, next) {
    if (!Array.isArray(next) || !next.length) return next || [];
    const before = Array.isArray(previous) ? previous : [];
    const byText = new Map(next.map((task) => [task.text, task]));
    const merged = before
      .filter((task) => byText.has(task.text) || task.status === 'done')
      .map((task) => byText.get(task.text) || task);
    for (const task of next) if (!before.some((old) => old.text === task.text)) merged.push(task);
    return merged.slice(0, MAX_TASKS);
  }

  const api = { parseTodos, countDone, openTasks, describeSaved, describeNudge, titleOf, mergeTasks, MAX_TASKS };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxTodo = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
