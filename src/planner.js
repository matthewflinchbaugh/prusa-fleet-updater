import { compareVersions, targetText } from './version.js';

export const FLASHABLE = new Set(['IDLE', 'READY', 'STOPPED', 'FINISHED']);
const BED_CHECK = new Set(['STOPPED', 'FINISHED']);
const BUSY = new Set(['PRINTING', 'PAUSED', 'BUSY', 'MANIPULATING']);

/**
 * Decide what may happen to one printer now. Pure: no requests, no clock.
 * status: updated | newer | unsupported | offline | waiting | hold | eligible
 * checks: things a person must confirm first ("bed", "owner").
 */
export function classify(p) {
  const out = (status, reason, checks = []) => ({ status, reason, checks });
  if (!p.canUpdate) return out('unsupported', 'Connect offers no remote firmware update for this printer');
  if (!p.target) return out('hold', p.targetNote ?? 'No matching firmware file found');
  const diff = compareVersions(p.version, targetText(p.target));
  if (diff === null) return out('hold', `Cannot read version "${p.version}"`);
  if (diff === 0) return out('updated', 'On the target version');
  if (diff > 0) return out('newer', 'Newer than the stable release, left alone');
  if (p.target.release !== 'stable') return out('hold', 'The offered firmware is not a stable release');
  if (p.target.typeMismatch) return out('hold', 'The offered file is for another printer type');
  if (!p.canUse) return out('hold', 'Your account may not control this printer');
  const checks = p.otherOwner ? ['owner'] : [];
  if (p.state === 'OFFLINE') return out('offline', 'Not connected', checks);
  if (BUSY.has(p.state)) return out('waiting', `Printer is ${p.state.toLowerCase()}`, checks);
  if (!FLASHABLE.has(p.state)) return out('hold', `Printer reports ${p.state}. Check it in person`, checks);
  if (BED_CHECK.has(p.state)) checks.push('bed');
  return out('eligible', 'Ready to update', checks);
}

export const BUCKETS = ['needsUpdate', 'updated', 'newer', 'unsupported'];
export function bucket(p) {
  const { status } = classify(p);
  return status === 'updated' || status === 'newer' || status === 'unsupported' ? status : 'needsUpdate';
}
