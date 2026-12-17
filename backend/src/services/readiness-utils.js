'use strict';

const DISK_DEGRADED_BYTES = 1.5 * 1024 ** 3;

function versionNumber(value) {
  return Number(String(value || '').match(/^\d+/)?.[0] || 0);
}

function schemaCompatibility(databaseVersion, codeVersion) {
  const database = versionNumber(databaseVersion);
  const code = versionNumber(codeVersion);
  if (database > code) {
    return { ok: false, reason: 'schema_newer_than_code' };
  }
  if (database < code) {
    return { ok: false, reason: 'primary_migration_pending' };
  }
  return { ok: true, reason: null };
}

function egressStatus(report, maxAgeMs = 900000, now = Date.now()) {
  if (!report || typeof report !== 'object') {
    return { ok: false, required: true, reason: 'egress_check_missing_or_invalid' };
  }
  const checkedAt = Date.parse(report.checked_at || '');
  const stale = !Number.isFinite(checkedAt) || now - checkedAt > maxAgeMs;
  const failed = Number(report.required_failed);
  return {
    ok: failed === 0 && !stale,
    required: true,
    checked_at: report.checked_at || null,
    required_failed: Number.isFinite(failed) ? failed : null,
    reason: stale ? 'egress_report_stale' : failed === 0 ? null : 'required_egress_failed'
  };
}

function diskStatus(freeBytes, thresholdBytes = DISK_DEGRADED_BYTES) {
  if (freeBytes === null || freeBytes === undefined || freeBytes === '' ||
      !Number.isFinite(Number(freeBytes))) {
    return { ok: false, free_bytes: null, reason: 'disk_probe_unavailable' };
  }
  const free = Number(freeBytes);
  return {
    ok: free >= thresholdBytes,
    free_bytes: free,
    reason: free < thresholdBytes ? 'low_free_disk' : null
  };
}

module.exports = {
  DISK_DEGRADED_BYTES,
  versionNumber,
  schemaCompatibility,
  egressStatus,
  diskStatus
};
