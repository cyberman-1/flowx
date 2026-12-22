import { randomUUID } from 'node:crypto';

export function externalRunId(id) {
  return id == null ? null : id.slice(id.indexOf(':') + 1);
}

export function incidentView(row) {
  if (!row) return null;
  return { ...row, trigger_run_id: externalRunId(row.trigger_run_id),
    recovery_run_id: externalRunId(row.recovery_run_id) };
}

// Called only inside saveExecution, after the unique run and its lease have been checked.
export function recordTransitions(db, monitor, run) {
  const time = run.finished_at;
  const events = [];
  const incident = db.prepare("SELECT * FROM incidents WHERE monitor_id = ? AND status = 'OPEN'")
    .get(monitor.id);

  if (run.status === 'UP') {
    if (incident) {
      const resolved = db.prepare(`UPDATE incidents SET status = 'RESOLVED', resolved_at = ?,
        recovery_run_id = ? WHERE id = ? RETURNING *`).get(time, run.run_id, incident.id);
      events.push({ event: 'INCIDENT_RESOLVED', incident: resolved });
    }
  } else if (incident) {
    db.prepare('UPDATE incidents SET consecutive_failures = ? WHERE id = ?')
      .run(monitor.consecutive_failures, incident.id);
  } else if (monitor.consecutive_failures >= monitor.failure_threshold) {
    const opened = db.prepare(`INSERT INTO incidents
      (id,monitor_id,status,opened_at,trigger_run_id,failure_reason,consecutive_failures)
      VALUES (?,?,'OPEN',?,?,?,?) RETURNING *`).get(randomUUID(), monitor.id, time, run.run_id,
      run.error_message ?? run.status, monitor.consecutive_failures);
    events.push({ event: 'INCIDENT_OPENED', incident: opened });
  }

  const day = new Date(time).toISOString().slice(0, 10);
  if (run.tls_days_remaining != null && run.tls_days_remaining <= 14 && monitor.last_tls_alert_day !== day) {
    db.prepare('UPDATE monitors SET last_tls_alert_day = ? WHERE id = ?').run(day, monitor.id);
    events.push({ event: 'TLS_EXPIRING', incident: null });
  }

  if (!events.length) return;
  const suppressed = inMaintenance(db, monitor.id, time);
  const channels = db.prepare('SELECT id FROM alert_channels WHERE enabled = 1 AND workspace_id=?').all(monitor.workspace_id);
  for (const { event, incident } of events) {
    // Snapshot event data now so an immediate recovery cannot rewrite a queued opening.
    const payload = JSON.stringify({
      event, incident: incidentView(incident), timestamp: new Date(time).toISOString(),
      monitor: { id: monitor.id, name: monitor.name, status: run.status,
        tls_days_remaining: run.tls_days_remaining, tls_valid_to: run.tls_valid_to }
    });
    for (const channel of channels) {
      const incidentId = incident?.id ?? null;
      if (suppressed) {
        db.prepare(`INSERT INTO alert_deliveries
          (id,incident_id,monitor_id,channel_id,event_type,status,attempted_at)
          VALUES (?,?,?,?,?,'SUPPRESSED',?)`)
          .run(randomUUID(), incidentId, monitor.id, channel.id, event, time);
      } else {
        db.prepare(`INSERT INTO alert_outbox (incident_id,monitor_id,channel_id,event_type,payload_json)
          VALUES (?,?,?,?,?)`).run(incidentId, monitor.id, channel.id, event, payload);
      }
    }
  }
}

export function inMaintenance(db, id, time) {
  return Boolean(db.prepare(`SELECT 1 FROM maintenance_windows
    WHERE workspace_id=(SELECT workspace_id FROM monitors WHERE id=?) AND (monitor_id IS NULL OR monitor_id = ?) AND starts_at <= ? AND ends_at > ? LIMIT 1`)
    .get(id, id, time, time));
}
