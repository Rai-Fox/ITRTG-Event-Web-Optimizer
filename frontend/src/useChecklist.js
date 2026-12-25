import { useMemo, useState } from "react";
import { changeChecks, prepareChecklist } from "./checklist.js";
import { readPurchaseTimes, writePurchaseTimes } from "./workspace.js";

const EMPTY = [];

export function useChecklist(instanceId, run) {
  const runId = run?.id;
  const purchases = run?.result?.purchases ?? EMPTY;
  const levels = run?.input.current_levels ?? EMPTY;
  const stored = useMemo(() => {
    if (!instanceId || !runId) return {};
    try { return readPurchaseTimes(window.localStorage, instanceId, runId); }
    catch { return {}; }
  }, [instanceId, runId]);
  const [change, setChange] = useState(null);
  const current = change?.base === stored ? change : null;
  const times = current?.times ?? stored;
  const checklist = useMemo(() => prepareChecklist(purchases, levels, times), [purchases, levels, times]);
  const start = useMemo(() => Date.parse(run?.created_at) || Date.now(), [run?.created_at, runId]);

  function commit(next, previous = checklist.times) {
    if (!instanceId || !runId) return;
    let failed = false;
    try { writePurchaseTimes(window.localStorage, instanceId, runId, next); }
    catch { failed = true; }
    setChange({ base: stored, times: next, previous, failed });
  }

  return {
    ...checklist, purchases, start,
    canUndo: Boolean(current?.previous),
    failed: current?.failed,
    undo: () => { if (current?.previous) commit(current.previous, null); },
    check: (items, checked = true) => commit(changeChecks(purchases, checklist.times, items, checked, Date.now())),
    changeTime: (items, time) => commit({ ...checklist.times, ...Object.fromEntries(items.map(p => [p.index, time])) }),
  };
}
