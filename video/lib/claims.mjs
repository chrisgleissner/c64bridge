function hasOwnPath(object, path) {
  const parts = path.split('.');
  let value = object;

  for (const part of parts) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function') || !Object.hasOwn(value, part)) {
      return { exists: false, value: undefined };
    }
    value = value[part];
  }

  return { exists: true, value };
}

function evidencePasses(evidence, { readText, facts }) {
  if (evidence && typeof evidence.file === 'string' && typeof evidence.pattern === 'string') {
    try {
      const content = readText(evidence.file).replace(/\s+/g, ' ');
      return new RegExp(evidence.pattern).test(content);
    } catch {
      return false;
    }
  }

  if (evidence && typeof evidence.fact === 'string') {
    const result = hasOwnPath(facts, evidence.fact);
    if (!result.exists) return false;
    if (Object.hasOwn(evidence, 'equals')) return result.value === evidence.equals;
    return Boolean(result.value);
  }

  return false;
}

export function checkClaims(claims, { readText, facts, captions }) {
  const failures = [];

  for (const claim of claims) {
    const evidence = Array.isArray(claim.evidence) ? claim.evidence : [];
    if (evidence.length === 0) {
      failures.push(`Claim ${claim.id} has no evidence`);
    } else {
      for (const item of evidence) {
        if (!evidencePasses(item, { readText, facts })) {
          failures.push(`Claim ${claim.id} has unsupported evidence`);
        }
      }
    }
  }

  for (const caption of captions) {
    if (/\d/.test(caption) || caption.includes('{facts.')) {
      if (!claims.some((claim) => claim.text === caption)) {
        failures.push(`Caption "${caption}" has no matching claim`);
      }
    }
  }

  return failures;
}
