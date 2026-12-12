export const ALLOWED_TIERS = new Set(['presentation', 'application', 'data', 'edge']);
export const ALLOWED_STATUSES = new Set(['healthy', 'degraded', 'down']);
export const ALLOWED_SEVERITIES = new Set(['critical', 'warning', 'info']);

/**
 * Validate and normalize payload for creating a monitored service.
 */
export function validateServiceInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object.' };
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const tier = typeof body.tier === 'string' ? body.tier.trim().toLowerCase() : '';
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
  const targetLatencyRaw = body.target_latency_ms ?? 150;
  const targetLatencyMs = Number(targetLatencyRaw);

  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,78}$/.test(name)) {
    return { error: 'Service name must be 2-79 characters (letters, digits, dot, underscore, hyphen).' };
  }
  if (!ALLOWED_TIERS.has(tier)) {
    return { error: 'Tier must be one of: presentation, application, data, edge.' };
  }
  if (!endpoint || endpoint.length > 255 || !/^(https?|postgres|redis):\/\/\S+$/i.test(endpoint)) {
    return { error: 'Endpoint must be a valid http(s), postgres, or redis URI (max 255 chars).' };
  }
  if (!Number.isInteger(targetLatencyMs) || targetLatencyMs < 10 || targetLatencyMs > 10000) {
    return { error: 'target_latency_ms must be an integer between 10 and 10000.' };
  }

  return {
    value: {
      name,
      tier,
      endpoint,
      target_latency_ms: targetLatencyMs,
    },
  };
}

/**
 * Validate optional forced outcome for manual health probes.
 */
export function validateProbeInput(body) {
  if (body == null) return { value: {} };
  if (typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Probe payload must be a JSON object.' };
  }
  if (body.forceStatus !== undefined && !ALLOWED_STATUSES.has(body.forceStatus)) {
    return { error: 'forceStatus must be one of: healthy, degraded, down.' };
  }
  return {
    value: {
      forceStatus: body.forceStatus,
    },
  };
}

/**
 * Validate and normalize payload for creating an incident.
 */
export function validateIncidentInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object.' };
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const severity = typeof body.severity === 'string' ? body.severity.trim().toLowerCase() : '';
  const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
  const serviceId = body.service_id == null || body.service_id === '' ? null : Number(body.service_id);

  if (title.length < 3 || title.length > 140) {
    return { error: 'Incident title must be between 3 and 140 characters.' };
  }
  if (!ALLOWED_SEVERITIES.has(severity)) {
    return { error: 'Severity must be one of: critical, warning, info.' };
  }
  if (summary.length > 1000) {
    return { error: 'Summary must be 1000 characters or fewer.' };
  }
  if (serviceId !== null && (!Number.isInteger(serviceId) || serviceId <= 0)) {
    return { error: 'service_id must be a positive integer when provided.' };
  }

  return {
    value: {
      title,
      severity,
      summary,
      service_id: serviceId,
    },
  };
}
