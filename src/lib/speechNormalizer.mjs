// Read-aloud: rewrites a chunk of an answer (already through cleanForSpeech)
// into what a voice should say. Interview answers are technical, and OS voices
// read "O(n log n)", "C++", "p99" or a URL literally, or skip them.
//
// Rules are ordered: URLs and symbols first (so later rules never see them),
// then abbreviations, Big-O, tech terms, units and money, acronyms last.
//
// Pure module — no DOM — so it is unit-testable.

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,;:!?)\]]/gi;

// Voices tend to misread these; everything else is left to the voice.
// Checked 2026-11-25 with Whisper on Piper amy and Windows David/Zira: an acronym
// starting with "A" is hyphenated, as "A W S" makes eSpeak read the article "a"
// ("a WS"); Postgres/Redis/pytest are respelled, as every voice said "posters",
// "readies" or "P test" otherwise.
const ACRONYMS = {
    AWS: 'A-W-S', GCP: 'G C P', API: 'A-P-I', APIs: "A-P-I's",
    SQL: 'sequel', NoSQL: 'no sequel', MySQL: 'my sequel', PostgreSQL: 'post-gress', Postgres: 'post-gress',
    Redis: 'Reddiss', pytest: 'pie test',
    GraphQL: 'graph Q L', gRPC: 'G R P C', OAuth: 'oh auth', SaaS: 'sass',
    JWT: 'J W T', LLM: 'L L M', LLMs: 'L L Ms', CI: 'C I', CD: 'C D',
    UI: 'U I', UX: 'U X', SDK: 'S D K', CLI: 'C L I', CDN: 'C D N', DNS: 'D N S',
    S3: 'S 3', EC2: 'E C 2', ETL: 'E T L', SRE: 'S R E', OOP: 'O O P',
    // Security terms, checked 2026-12-10 against eSpeak's phonemes for Piper amy:
    // read as words otherwise ("ee-um" for IAM, "eppum", "edder", "hit-rust",
    // "sisp") or a brand guessed wrong ("dig-ee cert", "sav-ih-int").
    IAM: 'I A-M', EPM: 'E P M', EDR: 'E D R', XDR: 'X D R', IDS: 'I D S', IPS: 'I P S',
    AD: 'A-D', ASA: 'A-S-A', QA: 'Q A', VA: 'V A', EC: 'E C', IIT: 'I I T',
    SOP: 'S O P', SOPs: "S O P's", CISSP: 'C I S S P', CISM: 'C I S M', CISA: 'C I S A', ISC2: 'I S C 2',
    HITRUST: 'high trust', OWASP: 'oh wasp', Saviynt: 'Savvy ent', Qualys: 'Kwahliss', DigiCert: 'Dijee cert',
    'ISO 27001': 'Iso twenty-seven oh oh one',
};
const ACRONYM_RE = new RegExp(`\\b(${Object.keys(ACRONYMS).join('|')})\\b`, 'g');

const EXTENSIONS = {
    py: 'P Y', ts: 'T S', tsx: 'T S X', js: 'J S', jsx: 'J S X', mjs: 'M J S',
    json: 'JSON', yaml: 'YAML', yml: 'YAML', md: 'markdown', csv: 'C S V',
    sql: 'sequel', go: 'go', rs: 'R S', java: 'java', rb: 'R B', cpp: 'C P P',
    sh: 'S H', html: 'H T M L', css: 'C S S', txt: 'text', env: 'env',
};
const FILE_RE = new RegExp(`\\b([\\w-]+)\\.(${Object.keys(EXTENSIONS).join('|')})\\b`, 'g');

const SCALE = { k: 'thousand', K: 'thousand', m: 'million', M: 'million', b: 'billion', B: 'billion', bn: 'billion', BN: 'billion' };
const CURRENCY = { $: 'dollars', '€': 'euros', '£': 'pounds', '₹': 'rupees' };
const SINGULAR = { dollars: 'dollar', euros: 'euro', pounds: 'pound', rupees: 'rupee' };

function speakMath(expr) {
    const s = expr.trim()
        .replace(/\s*\^\s*2\b|²/g, ' squared')
        .replace(/\s*\^\s*3\b|³/g, ' cubed')
        .replace(/\s*\^\s*(\w+)/g, ' to the $1')
        .replace(/\bsqrt\s*\(?\s*(\w+)\s*\)?|√\s*(\w+)/g, (_, a, b) => `square root of ${a ?? b}`)
        .replace(/(\w)!/g, '$1 factorial')
        .replace(/\s*[*·×]\s*/g, ' times ')
        .replace(/\s*\+\s*/g, ' plus ')
        .replace(/\s+-\s+/g, ' minus ')
        .replace(/\s*\/\s*/g, ' over ')
        .replace(/\blog\s*\(\s*(\w+)\s*\)/g, 'log $1')
        .replace(/\bnlogn\b/g, 'n log n')
        .replace(/[()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return s === '1' ? 'one' : s;
}

export function normalizeForSpeech(text) {
    if (typeof text !== 'string' || !text) return '';
    let s = text
        // Links and symbols first.
        .replace(URL_RE, 'a link')
        .replace(/\s*(?:->|=>|→|⟶|⇒|➔|➜)\s*/g, ', ')
        .replace(/\s*(?:<-|←|⟵|⇐)\s*/g, ', ')
        .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}️‍⃣]/gu, '')
        .replace(/[•·▪■□●○◆◇★☆✓✔✗✘|]/g, ' ')
        // Abbreviations.
        .replace(/\be\.g\.(?=[\s,]|$)/gi, 'for example')
        .replace(/\bi\.e\.(?=[\s,]|$)/gi, 'that is')
        .replace(/\bvs\.?(?=\s)/g, 'versus') // lowercase only: "VS Code" is a name
        .replace(/\betc\.(?=\s+[a-z])/g, 'et cetera')
        .replace(/\betc\./g, 'et cetera.')
        .replace(/\bapprox\.(?=\s)/gi, 'approximately')
        .replace(/\bw\/o\b/gi, 'without')
        .replace(/(^|\s)w\/(?=\s)/gi, '$1with')
        .replace(/\band\/or\b/gi, 'and or')
        // Complexity: O(n log n), Θ(n), Ω(1).
        .replace(/([OΘΩ])\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g, (_, sym, inner) =>
            `${sym === 'O' ? 'O' : sym === 'Θ' ? 'theta' : 'omega'} of ${speakMath(inner)}`)
        // Languages and frameworks.
        .replace(/\bC\+\+/g, 'C plus plus')
        .replace(/\b([CF])#/g, '$1 sharp')
        .replace(/\.NET\b/g, ' dot net')
        .replace(/\b([A-Z][\w]*)\.js\b/g, '$1 J S')
        .replace(/\b[kK]8s\b/g, 'Kubernetes')
        .replace(/\bi18n\b/g, 'internationalization')
        .replace(/\ba11y\b/g, 'accessibility')
        .replace(/\bCI\/CD\b/g, 'C I C D')
        .replace(/\bI\/O\b/g, 'I O')
        .replace(/\b([A-Z]{2,})\/([A-Z]{2,})\b/g, '$1 $2')
        .replace(FILE_RE, (_, name, ext) => `${name} dot ${EXTENSIONS[ext]}`)
        // Money before bare scales, so "$2M" is not read as "2 million" then "$".
        .replace(/([$€£₹])\s?(\d+(?:[.,]\d+)*)(?:\s?(bn|BN|[kKmMbB](?![a-zA-Z])|thousand\b|million\b|billion\b|trillion\b))?/g,
            (_, cur, amount, scale) => {
                const unit = CURRENCY[cur];
                const sc = scale ? (SCALE[scale] ?? scale) : '';
                const word = !sc && amount === '1' ? SINGULAR[unit] : unit;
                return [amount, sc, word].filter(Boolean).join(' ');
            })
        // Units and numbers.
        .replace(/\bp(\d{2,3}(?:\.\d+)?)\b/gi, 'P $1')
        // "3.5x faster" is "times"; "802.1X" is a standard, which the Natural voice
        // spells (piperVoice.mjs) — the 2026-12-16 mock heard "802.1 times".
        .replace(/(?<![\d.])\b(?!802\.)(\d+(?:\.\d+)?)[xX]\b/g, '$1 times')
        .replace(/(\d)\s?%/g, '$1 percent')
        .replace(/\b(\d+(?:\.\d+)?)\s?ms\b/g, '$1 milliseconds')
        .replace(/\b(\d+(?:\.\d+)?)\s?(?:k|K)\b/g, '$1 thousand')
        .replace(/\b(\d+(?:\.\d+)?)\s?M\b/g, '$1 million')
        .replace(/\b(\d+(?:\.\d+)?)\s?(?:bn|B)\b/g, '$1 billion')
        .replace(/\b(\d+(?:\.\d+)?)\s?(KB|MB|GB|TB)\b/g, (_, n, u) =>
            `${n} ${{ KB: 'kilobytes', MB: 'megabytes', GB: 'gigabytes', TB: 'terabytes' }[u]}`)
        .replace(/~\s?(?=\d)/g, 'about ')
        .replace(/≈\s?/g, 'about ')
        .replace(/<=\s?(?=\d)|≤\s?/g, 'at most ')
        .replace(/>=\s?(?=\d)|≥\s?/g, 'at least ')
        .replace(/<\s?(?=\d)/g, 'under ')
        .replace(/>\s?(?=\d)/g, 'over ')
        .replace(/#(?=\d)/g, 'number ')
        .replace(/\s&\s/g, ' and ')
        // Acronyms last, once nothing above still needs their spelling.
        .replace(ACRONYM_RE, (m) => ACRONYMS[m])
        // Markdown leftovers that are only noise when spoken.
        .replace(/[*#$]/g, '')
        .replace(/\s+([,.;:!?])/g, '$1')
        .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
        .replace(/^[\s,;:]+/, '')
        .replace(/\s+/g, ' ')
        .trim();
    return s;
}
