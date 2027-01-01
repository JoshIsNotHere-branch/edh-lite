import { mkdir, writeFile } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import readline from 'node:readline';

const HEADERS = {
  'User-Agent': 'EDHLite-CardSync/4.0 (+https://github.com/JoshIsNotHere-branch/edh-lite)',
  'Accept': 'application/json;q=0.9,*/*;q=0.8'
};
const IMG_PREFIX = 'https://cards.scryfall.io/';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
const FORCE = process.env.FORCE_SYNC === 'true';
const REPO = process.env.GITHUB_REPOSITORY || '';

const SPELLBOOK_URLS = [
  'https://json.commanderspellbook.com/variants.json.gz',
  'https://json.commanderspellbook.com/variants.json'
];
const MANAPOOL_SINGLES_URL = 'https://manapool.com/api/v1/prices/singles';
const MTGJSON_IDENTIFIERS_URL = 'https://mtgjson.com/api/v5/csv/cardIdentifiers.csv.gz';
const MTGJSON_PRICES_URL = 'https://mtgjson.com/api/v5/AllPricesToday.json.gz';

function roundPrice(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return null;
  return Math.round(v * 100) / 100;
}

function minPrice(a, b) {
  if (a === null || a === undefined) return b ?? null;
  if (b === null || b === undefined) return a ?? null;
  return b < a ? b : a;
}

function normCardKey(name) {
  return String(name || '').split('//')[0].trim().toLowerCase();
}

function compactUri(uris, k1, k2, k3) {
  const raw = uris?.[k1] || uris?.[k2] || uris?.[k3] || '';
  if (!raw) return undefined;
  // Strip Scryfall's volatile ?timestamp on deterministic CDN paths to save ~420 KB & preserve SW art cache hits across syncs
  const clean = raw.startsWith(IMG_PREFIX) ? raw.split('?')[0] : raw;
  return clean.startsWith(IMG_PREFIX) ? '~' + clean.slice(IMG_PREFIX.length) : clean;
}

function getBulkDownloadUrl(entry) {
  if (!entry || typeof entry !== 'object') return '';
  const candidate = String(entry.jsonl_download_uri || entry.download_uri || entry.permalink_uri || '').trim();
  if (!candidate) return '';
  if (!/^https:\/\/(data|api)\.scryfall\.(io|com)\//i.test(candidate)) {
    throw new Error(`Rejected unexpected Scryfall bulk host: ${candidate}`);
  }
  return candidate;
}

function slimCard(c, allSetsSet, setNamesByCode) {
  const id = String(c.id || '');
  const faces = Array.isArray(c.card_faces) && c.card_faces.length > 1
    ? c.card_faces.map((f) => ({
        n: f.name,
        m: f.mana_cost || undefined,
        t: f.type_line || undefined,
        o: f.oracle_text || undefined,
        pw: f.power ?? undefined,
        to: f.toughness ?? undefined,
        ly: f.loyalty ?? undefined,
        ar: f.artist || undefined,
        ia: compactUri(f.image_uris, 'art', 'art_crop', 'small'),
        ig: compactUri(f.image_uris, 'grid', 'normal', 'jpeg')
      }))
    : undefined;

  const usd = c.prices?.usd ? Number(c.prices.usd) : (c.prices?.usd_foil ? Number(c.prices.usd_foil) : undefined);
  const sCode = c.set || '';
  const sLow = sCode.toLowerCase();
  const rChar = (c.rarity || 'c')[0];
  const cmc = typeof c.cmc === 'number' ? c.cmc : 0;

  // schemaVersion 4: omit deterministic single-face UUID URIs (~4.6 MB saved; client synthesizes ~art|grid/front/{i[0]}/{i[1]}/{i}.webp)
  let ia = compactUri(c.image_uris, 'art', 'art_crop', 'small');
  let ig = compactUri(c.image_uris, 'grid', 'normal', 'jpeg');
  if (!faces && UUID_RE.test(id)) {
    const stdA = `~art/front/${id[0]}/${id[1]}/${id}.webp`;
    const stdG = `~grid/front/${id[0]}/${id[1]}/${id}.webp`;
    if ((!ia || ia === stdA) && (!ig || ig === stdG)) {
      ia = undefined;
      ig = undefined;
    }
  }

  // Omit set_name whenever it matches sets-slim.json (~0.81 MB saved; client resolves via CardProto.set_name)
  const sn = (c.set_name && (!setNamesByCode || setNamesByCode.get(sLow) !== c.set_name))
    ? c.set_name
    : undefined;

  return {
    i: id,
    n: c.name,
    m: c.mana_cost || undefined,
    v: cmc !== 0 ? cmc : undefined,
    t: c.type_line || undefined,
    o: c.oracle_text || undefined,
    c: Array.isArray(c.colors) && c.colors.length ? c.colors.join('') : undefined,
    d: Array.isArray(c.color_identity) && c.color_identity.length ? c.color_identity.join('') : undefined,
    p: Array.isArray(c.produced_mana) && c.produced_mana.length ? c.produced_mana.join('') : undefined,
    r: rChar !== 'c' ? rChar : undefined,
    s: sCode || undefined,
    ss: allSetsSet && allSetsSet.size > 1 ? [...allSetsSet].join(',') : (allSetsSet && allSetsSet.size === 1 && !allSetsSet.has(sLow) ? [...allSetsSet][0] : undefined),
    sn,
    rd: c.released_at || undefined,
    er: typeof c.edhrec_rank === 'number' ? c.edhrec_rank : undefined,
    pw: c.power ?? undefined,
    to: c.toughness ?? undefined,
    ly: c.loyalty ?? undefined,
    ar: c.artist || undefined,
    u: usd,
    gc: c.game_changer ? 1 : undefined,
    ia,
    ig,
    f: faces
  };
}

// Tuple packing for schemaVersion 4 combos-slim.json:
// [id, u, p, b4 (0|1), pop, tc (0 if === u.length), m, rq] with trailing falsy slots trimmed (~4.2 MB saved)
function packComboTuple(c) {
  if (Array.isArray(c)) return c;
  const u = Array.isArray(c.u) ? c.u : [];
  const p = Array.isArray(c.p) ? c.p : [];
  const arr = [
    String(c.id || ''),
    u,
    p,
    c.b4 === 1 ? 1 : 0,
    Number(c.pop) || 0,
    (c.tc && c.tc !== u.length) ? Number(c.tc) : 0,
    c.m || '',
    c.rq || ''
  ];
  while (arr.length > 3 && !arr[arr.length - 1]) arr.pop();
  return arr;
}

async function fetchPreviousMeta() {
  if (!REPO) return null;
  try {
    const res = await fetch(`https://raw.githubusercontent.com/${REPO}/card-data/meta.json?t=${Date.now()}`);
    if (res.ok) return await res.json();
  } catch (_) {}
  return null;
}

async function fetchExistingCombos() {
  if (!REPO) return null;
  try {
    const res = await fetch(`https://raw.githubusercontent.com/${REPO}/card-data/combos-slim.json?t=${Date.now()}`);
    if (res.ok) return await res.json();
  } catch (_) {}
  return null;
}

async function fetchExistingPrices() {
  if (!REPO) return null;
  try {
    const res = await fetch(`https://raw.githubusercontent.com/${REPO}/card-data/prices-slim.json?t=${Date.now()}`);
    if (res.ok) return await res.json();
  } catch (_) {}
  return null;
}

function latestPriceFromMap(dateMap) {
  if (!dateMap || typeof dateMap !== 'object') return null;
  let bestKey = '';
  let bestVal = null;
  for (const [k, v] of Object.entries(dateMap)) {
    const num = roundPrice(v);
    if (num !== null && k >= bestKey) {
      bestKey = k;
      bestVal = num;
    }
  }
  return bestVal;
}

// Zero-dependency streaming parser for MTGJSON AllPricesToday.json.gz ({"meta":...,"data":{"<uuid>":{...}}})
async function streamMtgjsonDataMapFromUrl(url, wantedUuids, onEntry) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(240000) });
  if (!res.ok) throw new Error(`MTGJSON HTTP ${res.status} for ${url}`);

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const contentEncoding = (res.headers.get('content-encoding') || '').toLowerCase();
  const needsGunzip = (url.includes('.gz') || contentType.includes('gzip')) && !contentEncoding.includes('gzip');

  let nodeStream = Readable.fromWeb(res.body);
  if (needsGunzip) nodeStream = nodeStream.pipe(createGunzip());

  const decoder = new TextDecoder('utf-8');
  let inDataObj = false;
  let rootDepth = 0;
  let inString = false;
  let escape = false;
  let keyBuf = '';
  let lastRootKey = '';
  let capturingKey = false;
  let afterRootColon = false;

  // Inside "data": { "<uuid>": { ... }, ... }
  let itemDepth = 0;
  let entryUuid = '';
  let capturingUuid = false;
  let shouldCaptureBody = false;
  let objParts = [];
  let curPart = '';

  for await (const chunk of nodeStream) {
    const str = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    const len = str.length;

    for (let i = 0; i < len; i++) {
      const ch = str[i];

      if (!inDataObj) {
        if (inString) {
          if (escape) {
            escape = false;
            if (capturingKey && keyBuf.length < 24) keyBuf += ch;
          } else if (ch === '\\') {
            escape = true;
          } else if (ch === '"') {
            inString = false;
            if (capturingKey) {
              lastRootKey = keyBuf;
              capturingKey = false;
            }
          } else if (capturingKey && keyBuf.length < 24) {
            keyBuf += ch;
          }
          continue;
        }
        if (ch === '"') {
          inString = true;
          if (rootDepth === 1 && !afterRootColon) {
            capturingKey = true;
            keyBuf = '';
          }
        } else if (ch === ':' && rootDepth === 1) {
          afterRootColon = (lastRootKey === 'data');
        } else if (ch === '{') {
          if (rootDepth === 1 && afterRootColon) {
            inDataObj = true;
            itemDepth = 0;
            afterRootColon = false;
          } else {
            rootDepth++;
            afterRootColon = false;
          }
        } else if (ch === '}') {
          if (rootDepth > 0) rootDepth--;
          afterRootColon = false;
        } else if (ch === ',' && rootDepth === 1) {
          afterRootColon = false;
          lastRootKey = '';
        }
        continue;
      }

      if (itemDepth === 0) {
        if (inString) {
          if (escape) {
            escape = false;
            if (capturingUuid && keyBuf.length < 48) keyBuf += ch;
          } else if (ch === '\\') {
            escape = true;
          } else if (ch === '"') {
            inString = false;
            if (capturingUuid) {
              entryUuid = keyBuf;
              capturingUuid = false;
            }
          } else if (capturingUuid && keyBuf.length < 48) {
            keyBuf += ch;
          }
          continue;
        }
        if (ch === '"') {
          inString = true;
          capturingUuid = true;
          keyBuf = '';
        } else if (ch === '{') {
          itemDepth = 1;
          shouldCaptureBody = Boolean(entryUuid && wantedUuids.has(entryUuid));
          objParts = [];
          curPart = shouldCaptureBody ? '{' : '';
          inString = false;
          escape = false;
        } else if (ch === '}') {
          try { nodeStream.destroy(); } catch (_) {}
          return;
        }
        continue;
      }

      if (shouldCaptureBody) {
        curPart += ch;
        if (curPart.length >= 4096) {
          objParts.push(curPart);
          curPart = '';
        }
      }

      if (inString) {
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
        else if (ch === '"') inString = false;
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        itemDepth++;
      } else if (ch === '}') {
        itemDepth--;
        if (itemDepth === 0) {
          if (shouldCaptureBody) {
            if (curPart) objParts.push(curPart);
            const jsonStr = objParts.length === 1 ? objParts[0] : objParts.join('');
            objParts = [];
            curPart = '';
            try {
              onEntry(entryUuid, JSON.parse(jsonStr));
            } catch (_) {}
          }
          entryUuid = '';
          shouldCaptureBody = false;
        }
      }
    }
  }
}

async function buildVendorPricesOverlay(cardPricesByKey, printMetaByScryfallId) {
  const printPricesByPk = new Map(); // `${set}:${cn}` -> [mpReg, mpFoil, ckReg, ckFoil]
  const ensurePrintArr = (pk) => {
    let arr = printPricesByPk.get(pk);
    if (!arr) {
      arr = [null, null, null, null];
      printPricesByPk.set(pk, arr);
    }
    return arr;
  };
  const ensureCardArr = (ck) => {
    let arr = cardPricesByKey.get(ck);
    if (!arr) {
      // [tcgFoil, eurReg, eurFoil, mpReg, mpFoil, ckReg, ckFoil]
      arr = [null, null, null, null, null, null, null];
      cardPricesByKey.set(ck, arr);
    }
    return arr;
  };

  let mpMatched = 0;
  try {
    console.log(`Streaming Mana Pool singles prices from ${MANAPOOL_SINGLES_URL}...`);
    await streamSpellbookVariantsFromUrl(MANAPOOL_SINGLES_URL, (item) => {
      if (!item || typeof item !== 'object') return;
      const sid = String(item.scryfall_id || '').toLowerCase();
      const meta = sid ? printMetaByScryfallId.get(sid) : null;
      if (!meta) return;

      const mpReg = item.price_cents != null ? roundPrice(Number(item.price_cents) / 100) : null;
      const rawFoilCents = item.price_cents_foil ?? item.price_cents_etched ?? null;
      const mpFoil = rawFoilCents != null ? roundPrice(Number(rawFoilCents) / 100) : null;
      if (mpReg === null && mpFoil === null) return;

      mpMatched++;
      const cArr = ensureCardArr(meta.cardKey);
      cArr[3] = minPrice(cArr[3], mpReg);
      cArr[4] = minPrice(cArr[4], mpFoil);
      if (meta.pk) {
        const pArr = ensurePrintArr(meta.pk);
        pArr[0] = minPrice(pArr[0], mpReg);
        pArr[1] = minPrice(pArr[1], mpFoil);
      }
    });
    console.log(`Indexed Mana Pool prices across ${mpMatched.toLocaleString()} Commander printings.`);
  } catch (err) {
    console.warn(`Warning: Mana Pool feed stream failed (${err.message}); continuing with MTGJSON fallback.`);
  }

  let ckMatched = 0;
  try {
    console.log(`Streaming MTGJSON identifier map from ${MTGJSON_IDENTIFIERS_URL}...`);
    const idRes = await fetch(MTGJSON_IDENTIFIERS_URL, { headers: HEADERS, signal: AbortSignal.timeout(180000) });
    if (!idRes.ok) throw new Error(`MTGJSON identifiers HTTP ${idRes.status}`);
    const idContentEnc = (idRes.headers.get('content-encoding') || '').toLowerCase();
    let idStream = Readable.fromWeb(idRes.body);
    if (!idContentEnc.includes('gzip')) idStream = idStream.pipe(createGunzip());

    const uuidToMeta = new Map();
    const rl = readline.createInterface({ input: idStream, crlfDelay: Infinity });
    let isHeader = true;
    let uuidCol = 0;
    let sfCol = 1;
    for await (const line of rl) {
      if (!line) continue;
      if (isHeader) {
        isHeader = false;
        const cols = line.split(',').map((h) => h.replace(/^"|"$/g, '').trim());
        const uIdx = cols.indexOf('uuid');
        const sIdx = cols.indexOf('scryfallId');
        if (uIdx >= 0) uuidCol = uIdx;
        if (sIdx >= 0) sfCol = sIdx;
        continue;
      }
      // Fast low-allocation CSV column slicer for UUID columns
      const parts = line.split(',', Math.max(uuidCol, sfCol) + 2);
      const uuid = (parts[uuidCol] || '').replace(/^"|"$/g, '').trim();
      const sfId = (parts[sfCol] || '').replace(/^"|"$/g, '').trim().toLowerCase();
      if (!uuid || !sfId) continue;
      const meta = printMetaByScryfallId.get(sfId);
      if (meta) uuidToMeta.set(uuid, meta);
    }
    console.log(`Mapped ${uuidToMeta.size.toLocaleString()} MTGJSON UUIDs to Commander paper printings.`);

    if (uuidToMeta.size > 0) {
      console.log(`Streaming Card Kingdom & fallback vendor prices from ${MTGJSON_PRICES_URL}...`);
      await streamMtgjsonDataMapFromUrl(MTGJSON_PRICES_URL, uuidToMeta, (uuid, obj) => {
        const meta = uuidToMeta.get(uuid);
        const paper = obj?.paper;
        if (!meta || !paper || typeof paper !== 'object') return;

        const ckRetail = paper.cardkingdom?.retail;
        const ckReg = latestPriceFromMap(ckRetail?.normal);
        const ckFoil = minPrice(latestPriceFromMap(ckRetail?.foil), latestPriceFromMap(ckRetail?.etched));

        const mpRetail = paper.manapool?.retail;
        const mpFbReg = latestPriceFromMap(mpRetail?.normal);
        const mpFbFoil = minPrice(latestPriceFromMap(mpRetail?.foil), latestPriceFromMap(mpRetail?.etched));

        const cmRetail = paper.cardmarket?.retail;
        const cmFbReg = latestPriceFromMap(cmRetail?.normal);
        const cmFbFoil = minPrice(latestPriceFromMap(cmRetail?.foil), latestPriceFromMap(cmRetail?.etched));

        const cArr = ensureCardArr(meta.cardKey);
        if (ckReg !== null || ckFoil !== null) {
          ckMatched++;
          cArr[5] = minPrice(cArr[5], ckReg);
          cArr[6] = minPrice(cArr[6], ckFoil);
        }
        if (mpMatched === 0 && (mpFbReg !== null || mpFbFoil !== null)) {
          cArr[3] = minPrice(cArr[3], mpFbReg);
          cArr[4] = minPrice(cArr[4], mpFbFoil);
        }
        if (cArr[1] === null && cmFbReg !== null) cArr[1] = cmFbReg;
        if (cArr[2] === null && cmFbFoil !== null) cArr[2] = cmFbFoil;

        if (meta.pk && (ckReg !== null || ckFoil !== null || (mpMatched === 0 && (mpFbReg !== null || mpFbFoil !== null)))) {
          const pArr = ensurePrintArr(meta.pk);
          if (ckReg !== null) pArr[2] = minPrice(pArr[2], ckReg);
          if (ckFoil !== null) pArr[3] = minPrice(pArr[3], ckFoil);
          if (mpMatched === 0) {
            if (mpFbReg !== null) pArr[0] = minPrice(pArr[0], mpFbReg);
            if (mpFbFoil !== null) pArr[1] = minPrice(pArr[1], mpFbFoil);
          }
        }
      });
      console.log(`Indexed Card Kingdom prices across ${ckMatched.toLocaleString()} Commander printings.`);
    }
  } catch (err) {
    console.warn(`Warning: MTGJSON Card Kingdom price stream failed (${err.message}).`);
  }

  const cardsOut = {};
  let cardsCnt = 0;
  for (const [k, arr] of cardPricesByKey.entries()) {
    if (arr.some((v) => v !== null)) {
      cardsOut[k] = arr;
      cardsCnt++;
    }
  }
  const printsOut = {};
  let printsCnt = 0;
  for (const [pk, arr] of printPricesByPk.entries()) {
    if (arr.some((v) => v !== null)) {
      printsOut[pk] = arr;
      printsCnt++;
    }
  }

  if (cardsCnt < 100) return null;
  return {
    meta: {
      updatedAt: new Date().toISOString().slice(0, 10),
      cardsCount: cardsCnt,
      printsCount: printsCnt,
      vendors: ['tcgplayer', 'manapool', 'cardkingdom', 'cardmarket']
    },
    // cards[normCardKey] = [tcgFoil, eurReg, eurFoil, mpReg, mpFoil, ckReg, ckFoil]
    cards: cardsOut,
    // prints["set:cn"] = [mpReg, mpFoil, ckReg, ckFoil]
    prints: printsOut
  };
}

async function fetchPaperSets() {
  const res = await fetch('https://api.scryfall.com/sets', { headers: HEADERS, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Sets HTTP ${res.status}`);
  const data = await res.json();
  const today = new Date().toISOString().slice(0, 10);
  const sets = (data.data || [])
    .filter((s) => !s.digital && !['token', 'memorabilia', 'minigame', 'vanguard'].includes(s.set_type))
    .map((s) => ({
      code: s.code,
      name: s.name,
      set_type: s.set_type,
      released_at: s.released_at || '',
      block: s.block || '',
      parent_set_code: s.parent_set_code || '',
      card_count: s.card_count || 0
    }));

  const releasedCodes = sets
    .filter((s) => s.released_at && s.released_at <= today && s.card_count > 0)
    .map((s) => s.code)
    .sort();

  return { sets, releasedSignature: `${releasedCodes.length}:${releasedCodes.slice(-8).join(',')}` };
}

async function streamJsonLinesFromUrl(url, onObject) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(300000) });
  if (!res.ok) throw new Error(`Download HTTP ${res.status} for ${url}`);

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const contentEncoding = (res.headers.get('content-encoding') || '').toLowerCase();
  const needsGunzip = (url.includes('.gz') || contentType.includes('gzip')) && !contentEncoding.includes('gzip');

  let nodeStream = Readable.fromWeb(res.body);
  if (needsGunzip) {
    nodeStream = nodeStream.pipe(createGunzip());
  }

  const rl = readline.createInterface({ input: nodeStream, crlfDelay: Infinity });
  for await (const rawLine of rl) {
    let line = rawLine.trim();
    if (!line || line === '[' || line === ']') continue;
    if (line.endsWith(',')) line = line.slice(0, -1);
    onObject(JSON.parse(line));
  }
}

function isBoardStateOnlyTemplate(tName) {
  const low = String(tName || '').toLowerCase();
  if (/nonland permanent.*mana|permanent.*tap.*produce|mana-producing|lands? you control|opponent|cards? in hand|devotion/.test(low) && !/cast|bounce|return .* to hand|sacrifice/.test(low)) {
    return true;
  }
  return false;
}

function classifyTwoCardFloor(v, totalPieces, resultLabels) {
  if (totalPieces !== 2) return 0;
  const bTag = String(v.bracketTag || v.bracket_tag || '').toUpperCase();
  const joined = resultLabels.join(' | ').toLowerCase();
  if (/you lose the game/.test(joined) && !/win the game|infinite/.test(joined)) return 0;
  if (/\b(infinite|near-infinite|win the game|wins the game|each opponent loses|lose the game|loses the game|draw the game|lock|extra turn|additional combat)\b/.test(joined)) {
    return 1;
  }
  if (bTag === 'R' || bTag === 'S' || bTag === 'P' || bTag === '4' || bTag === '5') return 1;
  return 0;
}

// Zero-dependency streaming JSON parser for >512 MB variants.json(.gz)
// Never materializes the full 512MB+ JSON string in V8 (bypasses 0x1fffffe8 string limit!)
async function streamSpellbookVariantsFromUrl(url, onVariant) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(300000) });
  if (!res.ok) throw new Error(`Spellbook HTTP ${res.status} for ${url}`);

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const contentEncoding = (res.headers.get('content-encoding') || '').toLowerCase();
  const needsGunzip = (url.includes('.gz') || contentType.includes('gzip')) && !contentEncoding.includes('gzip');

  let nodeStream = Readable.fromWeb(res.body);
  if (needsGunzip) {
    nodeStream = nodeStream.pipe(createGunzip());
  }

  const decoder = new TextDecoder('utf-8');
  let inVariantsArray = false;
  let rootDepth = 0;
  let itemDepth = 0;
  let inString = false;
  let escape = false;
  let keyBuf = '';
  let lastKey = '';
  let capturingKey = false;
  let afterColonForVariants = false;
  let objParts = [];
  let curPart = '';

  const TARGET_KEYS = new Set(['variants', 'results', 'combos', 'data']);

  for await (const chunk of nodeStream) {
    const str = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    const len = str.length;

    for (let i = 0; i < len; i++) {
      const ch = str[i];

      if (!inVariantsArray) {
        if (inString) {
          if (escape) {
            escape = false;
            if (capturingKey && keyBuf.length < 32) keyBuf += ch;
          } else if (ch === '\\') {
            escape = true;
          } else if (ch === '"') {
            inString = false;
            if (capturingKey) {
              lastKey = keyBuf;
              capturingKey = false;
            }
          } else if (capturingKey && keyBuf.length < 32) {
            keyBuf += ch;
          }
          continue;
        }

        if (ch === '"') {
          inString = true;
          if ((rootDepth === 1 || rootDepth === 2) && !afterColonForVariants) {
            capturingKey = true;
            keyBuf = '';
          }
        } else if (ch === ':' && (rootDepth === 1 || rootDepth === 2)) {
          afterColonForVariants = TARGET_KEYS.has(lastKey);
        } else if (ch === '{') {
          rootDepth++;
          afterColonForVariants = false;
        } else if (ch === '}') {
          rootDepth--;
          afterColonForVariants = false;
        } else if (ch === '[') {
          if (rootDepth === 0 || ((rootDepth === 1 || rootDepth === 2) && afterColonForVariants)) {
            inVariantsArray = true;
            itemDepth = 0;
            afterColonForVariants = false;
          } else {
            rootDepth++;
          }
        } else if (ch === ']') {
          if (rootDepth > 0) rootDepth--;
        } else if (ch === ',' && (rootDepth === 1 || rootDepth === 2)) {
          afterColonForVariants = false;
          lastKey = '';
        }
        continue;
      }

      // Inside the main variants array [...]
      if (itemDepth === 0) {
        if (ch === '{') {
          itemDepth = 1;
          objParts = [];
          curPart = '{';
          inString = false;
          escape = false;
        } else if (ch === ']') {
          // End of variants array — destroy stream early to save time & memory!
          try { nodeStream.destroy(); } catch (_) {}
          return;
        }
        continue;
      }

      curPart += ch;
      if (curPart.length >= 4096) {
        objParts.push(curPart);
        curPart = '';
      }

      if (inString) {
        if (escape) {
          escape = false;
        } else if (ch === '\\') {
          escape = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        itemDepth++;
      } else if (ch === '}') {
        itemDepth--;
        if (itemDepth === 0) {
          if (curPart) objParts.push(curPart);
          const jsonStr = objParts.length === 1 ? objParts[0] : objParts.join('');
          objParts = [];
          curPart = '';
          onVariant(JSON.parse(jsonStr));
        }
      }
    }
  }
}

async function fetchAndBuildSlimCombos(legalCardMap) {
  for (const url of SPELLBOOK_URLS) {
    try {
      console.log(`Streaming Commander Spellbook combos from ${url}...`);
      const cardTable = [];
      const cardIdxByName = new Map();
      const featTable = [];
      const featIdxByName = new Map();

      const getCardId = (canonicalName) => {
        let idx = cardIdxByName.get(canonicalName);
        if (idx === undefined) {
          idx = cardTable.length;
          cardTable.push(canonicalName);
          cardIdxByName.set(canonicalName, idx);
        }
        return idx;
      };

      const getFeatId = (label) => {
        const clean = String(label || '').trim();
        if (!clean) return -1;
        let idx = featIdxByName.get(clean);
        if (idx === undefined) {
          idx = featTable.length;
          featTable.push(clean);
          featIdxByName.set(clean, idx);
        }
        return idx;
      };

      const combos = [];
      const seenCardSets = new Map();
      let rawVisited = 0;

      await streamSpellbookVariantsFromUrl(url, (v) => {
        rawVisited++;
        if (!v || typeof v !== 'object') return;

        const leg = v.legalities || v.legality;
        if (leg && (leg.commander === false || leg.commander === 'not_legal' || leg.commander === 'banned')) return;
        if (v.spoiler === true) return;

        const rawUses = Array.isArray(v.uses) ? v.uses : (Array.isArray(v.cards) ? v.cards : []);
        if (rawUses.length < 2 || rawUses.length > 5) return;

        const canonicalCards = [];
        let allLegal = true;
        for (let j = 0; j < rawUses.length; j++) {
          const u = rawUses[j];
          const rawName = typeof u === 'string' ? u : (u?.card?.name || u?.name || '');
          const hit = legalCardMap.get(normCardKey(rawName)) || legalCardMap.get(String(rawName).trim().toLowerCase());
          if (!hit) {
            allLegal = false;
            break;
          }
          if (!canonicalCards.includes(hit.n)) canonicalCards.push(hit.n);
        }
        if (!allLegal || canonicalCards.length < 2) return;

        const rawReqs = Array.isArray(v.requires) ? v.requires : (Array.isArray(v.templates) ? v.templates : []);
        const reqLabels = [];
        let extraPieceCount = 0;
        for (let j = 0; j < rawReqs.length; j++) {
          const rq = rawReqs[j];
          const tName = typeof rq === 'string' ? rq : (rq?.template?.name || rq?.name || '');
          const qty = typeof rq === 'object' && Number.isInteger(rq?.quantity) && rq.quantity > 0 ? rq.quantity : 1;
          if (tName) {
            reqLabels.push(qty > 1 ? `${qty}x ${tName}` : tName);
            if (!isBoardStateOnlyTemplate(tName)) {
              extraPieceCount += qty;
            }
          }
        }

        const totalPieces = canonicalCards.length + extraPieceCount;
        if (totalPieces > 5) return;

        const rawProds = Array.isArray(v.produces) ? v.produces : (Array.isArray(v.results) ? v.results : []);
        const resultLabels = [];
        for (let j = 0; j < rawProds.length; j++) {
          const pr = rawProds[j];
          const fName = typeof pr === 'string' ? pr : (pr?.feature?.name || pr?.name || '');
          if (fName && !resultLabels.includes(fName)) resultLabels.push(fName);
        }
        if (!resultLabels.length) return;

        const cardIds = canonicalCards.map(getCardId).sort((a, b) => a - b);
        const sigKey = `${cardIds.join(',')}|${reqLabels.join(';')}`;
        const popularity = Number(v.popularity || 0);

        if (seenCardSets.has(sigKey)) {
          const prevIdx = seenCardSets.get(sigKey);
          const prev = combos[prevIdx];
          if (popularity <= (prev.pop || 0)) return;
        }

        const featIds = resultLabels.slice(0, 6).map(getFeatId).filter((x) => x >= 0);
        const b4 = classifyTwoCardFloor(v, totalPieces, resultLabels);

        // Keep combos-slim.json ultra-lean while 100% backwards-compatible:
        // - Omit `ci` (1.35 MB) because client derives exact color identity from `u` cards in O(1)
        // - Omit `tc` (0.86 MB) whenever `tc === cardIds.length` (94.7% of combos; client defaults `tc` to `u.length`)
        // - Omit full prose steps (`d`/`pr`), lazy-fetched on demand via fetchComboDetails(id)
        const entry = {
          id: String(v.id || `c${combos.length}`),
          u: cardIds,
          p: featIds,
          tc: totalPieces !== cardIds.length ? totalPieces : undefined,
          b4: b4 || undefined,
          m: String(v.manaNeeded || '').trim().slice(0, 60) || undefined,
          rq: reqLabels.length ? reqLabels.join(' + ').slice(0, 140) : undefined,
          pop: popularity > 0 ? popularity : undefined
        };

        if (seenCardSets.has(sigKey)) {
          combos[seenCardSets.get(sigKey)] = entry;
        } else {
          seenCardSets.set(sigKey, combos.length);
          combos.push(entry);
        }
      });

      console.log(`Streamed ${rawVisited.toLocaleString()} raw variants -> compacted ${combos.length.toLocaleString()} unique Commander combos.`);
      if (combos.length > 100) {
        combos.sort((a, b) => (b.pop || 0) - (a.pop || 0));
        return {
          meta: {
            count: combos.length,
            updatedAt: new Date().toISOString().slice(0, 10),
            source: 'commander-spellbook'
          },
          cards: cardTable,
          features: featTable,
          combos: combos.map(packComboTuple)
        };
      }
    } catch (err) {
      console.warn(`Warning: Spellbook stream failed on ${url}: ${err.message}`);
    }
  }
  return null;
}

async function main() {
  const prevMeta = await fetchPreviousMeta();
  const { sets, releasedSignature } = await fetchPaperSets();

  const bulkListRes = await fetch('https://api.scryfall.com/bulk-data', { headers: HEADERS, signal: AbortSignal.timeout(30000) });
  if (!bulkListRes.ok) throw new Error(`Bulk list HTTP ${bulkListRes.status}`);
  const bulkList = await bulkListRes.json();
  const oracleEntry = (bulkList.data || []).find((b) => b.type === 'oracle_cards');
  const defaultEntry = (bulkList.data || []).find((b) => b.type === 'default_cards');
  if (!oracleEntry) throw new Error('Could not find Scryfall oracle_cards bulk entry');

  const scryfallUpdatedAt = oracleEntry.updated_at || new Date().toISOString();
  const daysSinceLastSync = prevMeta?.updatedAt
    ? (Date.now() - Date.parse(prevMeta.updatedAt)) / (1000 * 60 * 60 * 24)
    : 999;

  // Also force rebuild automatically if previous combosCount was 0 or vendor prices-slim.json wasn't generated yet!
  const missingCombos = !prevMeta || Number(prevMeta.combosCount || 0) < 100;
  const missingPrices = !prevMeta || !prevMeta.pricesUpdatedAt;

  if (
    !FORCE &&
    !missingCombos &&
    !missingPrices &&
    prevMeta?.schemaVersion === 4 &&
    prevMeta?.releasedSignature === releasedSignature &&
    daysSinceLastSync < 6.5
  ) {
    console.log(`No new paper set released (${releasedSignature}) and last sync was ${daysSinceLastSync.toFixed(1)}d ago — skipping rebuild.`);
    return;
  }

  const paperSetCodes = new Set(sets.map((s) => s.code.toLowerCase()));
  const setNamesByCode = new Map(sets.map((s) => [s.code.toLowerCase(), s.name]));

  // Pass 1: Stream oracle_cards
  const oracleUrl = getBulkDownloadUrl(oracleEntry);
  console.log(`Streaming oracle_cards from ${oracleUrl}...`);
  const oracleById = new Map();
  let mtgoRepCount = 0;

  await streamJsonLinesFromUrl(oracleUrl, (c) => {
    if (c.legalities?.commander !== 'legal') return;
    if (/^A-/.test(c.name || '') || c.set_type === 'alchemy') return;
    if (['memorabilia', 'token', 'minigame', 'vanguard'].includes(c.set_type)) return;
    const oid = c.oracle_id || c.id;
    const isPaperRep = Array.isArray(c.games) && c.games.includes('paper') && paperSetCodes.has((c.set || '').toLowerCase());
    if (!isPaperRep) mtgoRepCount++;
    oracleById.set(oid, { card: c, isPaperRep, setsSet: isPaperRep ? new Set([c.set]) : new Set() });
  });

  console.log(`Loaded ${oracleById.size} Commander oracle cards (${mtgoRepCount} have MTGO representative printings like ME2/VMA that will be swapped to paper).`);

  // Pass 2: Stream default_cards to collect all paper set codes, swap MTGO reps for real paper printings, & index Scryfall/vendor printing IDs
  const cardPricesByKey = new Map(); // normCardKey -> [tcgFoil, eurReg, eurFoil, mpReg, mpFoil, ckReg, ckFoil]
  const printMetaByScryfallId = new Map(); // scryfallId (lowercase) -> { cardKey, pk }

  if (defaultEntry) {
    const defaultUrl = getBulkDownloadUrl(defaultEntry);
    console.log(`Indexing paper printings & prices from ${defaultUrl}...`);
    await streamJsonLinesFromUrl(defaultUrl, (p) => {
      const oid = p.oracle_id;
      if (!oid || !oracleById.has(oid)) return;
      if (!Array.isArray(p.games) || !p.games.includes('paper')) return;
      if (p.digital || ['memorabilia', 'token', 'minigame', 'vanguard', 'alchemy'].includes(p.set_type)) return;
      const sCode = (p.set || '').toLowerCase();
      if (!paperSetCodes.has(sCode)) return;

      const rec = oracleById.get(oid);
      rec.setsSet.add(sCode);

      const cardKey = normCardKey(rec.card.name || p.name);
      const cn = String(p.collector_number || '').trim().toLowerCase();
      const pk = (sCode && cn) ? `${sCode}:${cn}` : '';
      if (p.id && cardKey) {
        printMetaByScryfallId.set(String(p.id).toLowerCase(), { cardKey, pk });
      }

      const pUsd = p.prices?.usd ? roundPrice(p.prices.usd) : null;
      const pUsdFoil = minPrice(roundPrice(p.prices?.usd_foil), roundPrice(p.prices?.usd_etched));
      const pEur = roundPrice(p.prices?.eur);
      const pEurFoil = minPrice(roundPrice(p.prices?.eur_foil), roundPrice(p.prices?.eur_etched));

      if (cardKey && (pUsdFoil !== null || pEur !== null || pEurFoil !== null)) {
        let arr = cardPricesByKey.get(cardKey);
        if (!arr) {
          arr = [null, null, null, null, null, null, null];
          cardPricesByKey.set(cardKey, arr);
        }
        arr[0] = minPrice(arr[0], pUsdFoil);
        arr[1] = minPrice(arr[1], pEur);
        arr[2] = minPrice(arr[2], pEurFoil);
      }

      const curUsd = rec.card.prices?.usd ? Number(rec.card.prices.usd) : null;

      if (!rec.isPaperRep) {
        rec.card = p;
        rec.isPaperRep = true;
      } else if (pUsd !== null && (curUsd === null || pUsd < curUsd)) {
        rec.card.prices = { ...rec.card.prices, usd: String(pUsd) };
      }
    });
  }

  const slimCards = [];
  const legalCardMap = new Map();
  for (const { card, isPaperRep, setsSet } of oracleById.values()) {
    if (!isPaperRep && setsSet.size === 0) continue;
    const sc = slimCard(card, setsSet, setNamesByCode);
    slimCards.push(sc);
    legalCardMap.set(String(sc.n).toLowerCase(), sc);
    legalCardMap.set(normCardKey(sc.n), sc);
  }
  slimCards.sort((a, b) => a.n.localeCompare(b.n));
  console.log(`Indexed paper sets for ${slimCards.length} Commander cards.`);

  // Pass 3: Stream & compact Commander Spellbook combos
  let comboPayload = await fetchAndBuildSlimCombos(legalCardMap);
  if (!comboPayload) {
    console.log('Falling back to previous combos-slim.json from card-data branch if available...');
    const prevCombos = await fetchExistingCombos();
    if (prevCombos && Array.isArray(prevCombos.combos) && prevCombos.combos.length > 0) {
      comboPayload = {
        ...prevCombos,
        combos: prevCombos.combos.map(packComboTuple)
      };
    } else {
      console.warn('Warning: Spellbook returned 0 combos; writing minimal placeholder so client uses builtin core combos until next sync.');
      comboPayload = {
        meta: { count: 0, updatedAt: new Date().toISOString().slice(0, 10), source: 'empty' },
        cards: [],
        features: [],
        combos: []
      };
    }
  }

  // Pass 4: Build lazy multi-vendor price overlay (TCGplayer Foil, Cardmarket EUR, Mana Pool USD, Card Kingdom USD)
  // Stored in separate prices-slim.json so cards-slim.json keeps 0-byte cold-boot overhead!
  let pricesPayload = await buildVendorPricesOverlay(cardPricesByKey, printMetaByScryfallId);
  if (!pricesPayload) {
    console.log('Falling back to previous prices-slim.json from card-data branch if available...');
    pricesPayload = await fetchExistingPrices();
  }
  if (!pricesPayload) {
    pricesPayload = {
      meta: { updatedAt: new Date().toISOString().slice(0, 10), cardsCount: 0, printsCount: 0, vendors: ['tcgplayer', 'manapool', 'cardkingdom', 'cardmarket'] },
      cards: {},
      prints: {}
    };
  }

  const updatedAt = new Date().toISOString().slice(0, 10);
  const meta = {
    schemaVersion: 4,
    count: slimCards.length,
    setsCount: sets.length,
    combosCount: comboPayload.combos.length,
    combosUpdatedAt: comboPayload.meta?.updatedAt || updatedAt,
    pricesUpdatedAt: pricesPayload.meta?.updatedAt || updatedAt,
    pricesCardsCount: pricesPayload.meta?.cardsCount || 0,
    updatedAt,
    scryfallUpdatedAt,
    releasedSignature
  };

  await mkdir('./dist-data', { recursive: true });
  await Promise.all([
    writeFile('./dist-data/meta.json', JSON.stringify(meta, null, 2)),
    writeFile('./dist-data/sets-slim.json', JSON.stringify(sets)),
    writeFile('./dist-data/cards-slim.json', JSON.stringify({ meta, cards: slimCards })),
    writeFile('./dist-data/combos-slim.json', JSON.stringify(comboPayload)),
    writeFile('./dist-data/prices-slim.json', JSON.stringify(pricesPayload))
  ]);

  console.log(`Wrote ${slimCards.length} cards, ${sets.length} sets, ${comboPayload.combos.length} combos, and ${pricesPayload.meta?.cardsCount || 0} multi-vendor card price records to ./dist-data/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
