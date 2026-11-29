export function renderText(results) {
  const lines = [];
  const changeLines = (changes) => {
    lines.push(`  已修复 ${changes.length} 处`);
    for (const c of changes) {
      lines.push(`    ${c.rule}  ${c.file}${c.line ? `:${c.line}` : ''}`);
    }
  };

  for (const r of results) {
    lines.push(`memory-gardener  ${r.dir}`);
    if (r.error) {
      lines.push(`  写入失败，已中止：${r.error}`);
      // 失败前已落盘的改动必须如实报告，否则用户会以为一处都没改。
      if (r.changes?.length) changeLines(r.changes);
      lines.push('');
      continue;
    }
    if (r.findings.length === 0) {
      lines.push('  无问题');
      lines.push('');
      continue;
    }
    for (const f of r.findings) {
      const loc = f.line ? `${f.file}:${f.line}` : f.file;
      lines.push(`  ${f.level.toUpperCase().padEnd(5)} ${loc}  ${f.message}`);
    }
    const s = r.summary;
    lines.push(`  合计 error ${s.error}  warn ${s.warn}  info ${s.info}；可自动修 ${s.fixable}`);
    if (r.changes?.length) {
      lines.push(`  已修复 ${r.changes.length} 处`);
      for (const c of r.changes) {
        lines.push(`    ${c.rule}  ${c.file}${c.line ? `:${c.line}` : ''}`);
      }
      if (r.after) {
        lines.push(`  修复后 error ${r.after.error}  warn ${r.after.warn}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n').replace(/\n+$/, '');
}

export function renderJson(results) {
  // ok 依据修复后的状态：tidy 的职责就是把可修问题消掉，退出码与之一致。
  return JSON.stringify({
    ok: results.every((r) => !r.error && (r.after ?? r.summary).error === 0),
    results: results.map((r) => ({
      dir: r.dir,
      summary: r.summary,
      ...(r.after ? { after: r.after } : {}),
      findings: r.findings,
      changes: r.changes ?? [],
      ...(r.error ? { error: r.error } : {}),
    })),
  }, null, 2);
}
