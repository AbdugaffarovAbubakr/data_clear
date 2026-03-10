const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const args = { input: 'andijon.fixed.json', output: 'andijon.fixed.cleaned.json', report: 'svod.txt' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' || a === '-i') {
      args.input = argv[++i];
    } else if (a === '--output' || a === '-o') {
      args.output = argv[++i];
    } else if (a === '--report' || a === '-r') {
      args.report = argv[++i];
    }
  }
  return args;
}

function normalizePhone(phone) {
  if (phone === null || phone === undefined) return phone;
  const p = String(phone).trim();
  if (p === '+998') return p;
  if (p === '') return p;

  const digits = p.replace(/\D/g, '');
  if (digits === '') return p;

  if (digits.startsWith('998')) {
    if (digits.length >= 12) {
      const d = digits.slice(0, 12);
      return '+998' + d.slice(3);
    }
  }

  if (digits.length === 9) return '+998' + digits;
  if (digits.length === 10 && digits.startsWith('0')) return '+998' + digits.slice(1);
  if (digits.length === 12 && digits.startsWith('998')) return '+998' + digits.slice(3);

  // Cannot confidently fix
  return p;
}

function isObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function collectIdStats(data) {
  const idCounts = new Map();
  let maxNumeric = 0n;
  let duplicateIds = 0;
  let duplicateOccurrences = 0;

  for (const province of data) {
    const districts = (province && province.districts) || {};
    for (const dName of Object.keys(districts)) {
      const district = districts[dName] || {};
      const neighborhoods = district.neighborhoods || {};
      for (const nName of Object.keys(neighborhoods)) {
        const neigh = neighborhoods[nName] || {};
        const employees = neigh.employees;
        if (!employees) continue;

        const list = Array.isArray(employees) ? employees : [employees];
        for (const emp of list) {
          if (!isObject(emp)) continue;
          const id = emp.id;
          if (id === null || id === undefined || id === '') continue;
          const idStr = String(id);
          idCounts.set(idStr, (idCounts.get(idStr) || 0) + 1);
          if (/^\d+$/.test(idStr)) {
            try {
              const val = BigInt(idStr);
              if (val > maxNumeric) maxNumeric = val;
            } catch (_) {
              // ignore parse errors
            }
          }
        }
      }
    }
  }

  for (const [, count] of idCounts) {
    if (count > 1) {
      duplicateIds += 1;
      duplicateOccurrences += (count - 1);
    }
  }

  return { idCounts, maxNumeric, duplicateIds, duplicateOccurrences };
}

function cleanup(data, stats) {
  const { idCounts, maxNumeric, duplicateIds, duplicateOccurrences } = collectIdStats(data);
  const usedIds = new Set(idCounts.keys());
  const seenIds = new Set();
  let nextId = maxNumeric + 1n;

  stats.duplicateIdsDetected = duplicateIds;
  stats.duplicateIdExtraOccurrences = duplicateOccurrences;

  function newUniqueId() {
    while (usedIds.has(nextId.toString())) nextId += 1n;
    const id = nextId.toString();
    usedIds.add(id);
    nextId += 1n;
    return id;
  }

  for (const province of data) {
    stats.provinces += 1;
    const districts = (province && province.districts) || {};
    for (const dName of Object.keys(districts)) {
      stats.districts += 1;
      const district = districts[dName] || {};
      const neighborhoods = district.neighborhoods || {};
      for (const nName of Object.keys(neighborhoods)) {
        stats.neighborhoods += 1;
        const neigh = neighborhoods[nName] || {};
        const employees = neigh.employees;
        if (employees === null || employees === undefined) {
          stats.employeesNull += 1;
          continue;
        }

        const isArray = Array.isArray(employees);
        let list = null;
        if (isArray) {
          list = employees;
          stats.employeesArrayContainers += 1;
        } else if (isObject(employees)) {
          list = [employees];
          stats.employeesObjectContainers += 1;
        } else {
          stats.employeesOtherType += 1;
          if (stats.employeesOtherTypeSamples.length < 5) {
            stats.employeesOtherTypeSamples.push(
              `province=${province.name || province._id} district=${dName} neighborhood=${nName} type=${typeof employees}`
            );
          }
          continue;
        }

        const newList = list.map((emp) => {
          if (!isObject(emp)) {
            stats.employeesNonObject += 1;
            if (stats.employeesNonObjectSamples.length < 5) {
              stats.employeesNonObjectSamples.push(
                `province=${province.name || province._id} district=${dName} neighborhood=${nName} type=${typeof emp}`
              );
            }
            return emp;
          }

          stats.employeesTotal += 1;

          // Ensure unique id
          let id = emp.id;
          const idStr = (id === null || id === undefined) ? '' : String(id);
          const isDuplicate = idStr && (idCounts.get(idStr) || 0) > 1;

          if (!idStr) {
            stats.idsMissing += 1;
            const newId = newUniqueId();
            emp.id = newId;
            id = newId;
            stats.idsGenerated += 1;
          } else if (isDuplicate && seenIds.has(idStr)) {
            stats.idsDuplicateResolved += 1;
            const newId = newUniqueId();
            emp.id = newId;
            id = newId;
            stats.idsGenerated += 1;
          } else {
            stats.idsUnchanged += 1;
            if (idStr) seenIds.add(idStr);
          }

          // Normalize phone
          if (emp.phone !== undefined) {
            const orig = emp.phone;
            const origStr = (orig === null || orig === undefined) ? '' : String(orig).trim();
            if (origStr !== '') stats.phonesTotal += 1;
            if (origStr === '+998') stats.phonesKeptPlus998 += 1;

            const fixed = normalizePhone(orig);
            const fixedStr = (fixed === null || fixed === undefined) ? '' : String(fixed).trim();
            if (origStr !== '' && fixedStr !== origStr) stats.phonesNormalized += 1;
            if (origStr !== '' && fixedStr === origStr) stats.phonesUnchanged += 1;

            const valid = (fixedStr === '+998') || /^\+998\d{9}$/.test(fixedStr);
            if (origStr !== '' && !valid) {
              stats.phonesInvalidAfter += 1;
              if (fixedStr === origStr) stats.phonesUnfixable += 1;
            }

            emp.phone = fixed;
          }

          // Mahalla raisi: keep only specific fields
          if (emp.lavozimi === 'Mahalla raisi') {
            stats.mahallaRaisiTrimmed += 1;
            return {
              lavozimi: emp.lavozimi ?? null,
              fio: emp.fio ?? null,
              phone: emp.phone ?? null,
              id: emp.id ?? null,
            };
          }

          return emp;
        });

        neigh.employees = isArray ? newList : newList[0];
      }
    }
  }

  return data;
}

function formatReport(stats, inputPath, outputPath, reportPath, startedAt, finishedAt) {
  const lines = [];
  lines.push('Svod (hisobot)');
  lines.push(`Start: ${startedAt.toISOString()}`);
  lines.push(`Finish: ${finishedAt.toISOString()}`);
  lines.push('');
  lines.push(`Input: ${inputPath}`);
  lines.push(`Output: ${outputPath}`);
  lines.push(`Report: ${reportPath}`);
  lines.push('');
  lines.push('Struktura:');
  lines.push(`Provinces: ${stats.provinces}`);
  lines.push(`Districts: ${stats.districts}`);
  lines.push(`Neighborhoods: ${stats.neighborhoods}`);
  lines.push(`Employees processed (object records): ${stats.employeesTotal}`);
  lines.push('');
  lines.push('Employees containers:');
  lines.push(`employees as array: ${stats.employeesArrayContainers}`);
  lines.push(`employees as object: ${stats.employeesObjectContainers}`);
  lines.push(`employees null/undefined: ${stats.employeesNull}`);
  lines.push(`employees other type: ${stats.employeesOtherType}`);
  lines.push('');
  lines.push('ID work:');
  lines.push(`duplicate ids detected: ${stats.duplicateIdsDetected}`);
  lines.push(`duplicate extra occurrences: ${stats.duplicateIdExtraOccurrences}`);
  lines.push(`ids missing: ${stats.idsMissing}`);
  lines.push(`ids generated: ${stats.idsGenerated}`);
  lines.push(`ids duplicate resolved: ${stats.idsDuplicateResolved}`);
  lines.push(`ids unchanged: ${stats.idsUnchanged}`);
  lines.push('');
  lines.push('Phone work:');
  lines.push(`phones total (non-empty): ${stats.phonesTotal}`);
  lines.push(`phones normalized: ${stats.phonesNormalized}`);
  lines.push(`phones unchanged: ${stats.phonesUnchanged}`);
  lines.push(`phones kept as +998: ${stats.phonesKeptPlus998}`);
  lines.push(`phones invalid after normalize: ${stats.phonesInvalidAfter}`);
  lines.push(`phones unfixable (left as-is): ${stats.phonesUnfixable}`);
  lines.push('');
  lines.push('Mahalla raisi:');
  lines.push(`records trimmed to {lavozimi,fio,phone,id}: ${stats.mahallaRaisiTrimmed}`);
  lines.push('');
  lines.push('Issues / warnings:');
  lines.push(`non-object employees inside list: ${stats.employeesNonObject}`);
  if (stats.employeesNonObjectSamples.length) {
    lines.push(`samples (non-object): ${stats.employeesNonObjectSamples.join(' | ')}`);
  }
  lines.push(`employees with unsupported container type: ${stats.employeesOtherType}`);
  if (stats.employeesOtherTypeSamples.length) {
    lines.push(`samples (container): ${stats.employeesOtherTypeSamples.join(' | ')}`);
  }
  return lines.join('\n') + '\n';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(args.input);
  const outputPath = path.resolve(args.output);
  const reportPath = path.resolve(args.report);

  if (!fs.existsSync(inputPath)) {
    console.error(`Input file not found: ${inputPath}`);
    process.exit(1);
  }

  const startedAt = new Date();
  const raw = fs.readFileSync(inputPath, 'utf8');
  const data = JSON.parse(raw);
  const stats = {
    provinces: 0,
    districts: 0,
    neighborhoods: 0,
    employeesTotal: 0,
    employeesArrayContainers: 0,
    employeesObjectContainers: 0,
    employeesNull: 0,
    employeesOtherType: 0,
    employeesOtherTypeSamples: [],
    employeesNonObject: 0,
    employeesNonObjectSamples: [],
    duplicateIdsDetected: 0,
    duplicateIdExtraOccurrences: 0,
    idsMissing: 0,
    idsGenerated: 0,
    idsDuplicateResolved: 0,
    idsUnchanged: 0,
    phonesTotal: 0,
    phonesNormalized: 0,
    phonesUnchanged: 0,
    phonesKeptPlus998: 0,
    phonesInvalidAfter: 0,
    phonesUnfixable: 0,
    mahallaRaisiTrimmed: 0,
  };

  const cleaned = cleanup(data, stats);

  const out = JSON.stringify(cleaned, null, 2);
  fs.writeFileSync(outputPath, out, 'utf8');
  const finishedAt = new Date();
  const report = formatReport(stats, inputPath, outputPath, reportPath, startedAt, finishedAt);
  fs.writeFileSync(reportPath, report, 'utf8');
  console.log(`Done. Output: ${outputPath}`);
  console.log(`Report: ${reportPath}`);
}

if (require.main === module) {
  main();
}

