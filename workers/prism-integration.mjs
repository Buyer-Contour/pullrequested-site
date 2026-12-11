import { unwrapRetreatEmphasis } from './prism-retreat.mjs';

const intention = /^(?:I(?:['’]ll|['’]m going to| will| won['’]t| plan to| intend to| choose to| want to)\s|(?:from now on|next time)[,:]?\s|(?:my|one) (?:next step|practice) (?:is|will be)\s)/i;
const imperative = /^(?:ask|avoid|begin|breathe|check|choose|compare|consider|count|draft|drop|end|give|hold|keep|leave|limit|listen|look|make|name|note|notice|open|pause|plan|practice|prefer|read|record|reflect|remember|repeat|reply|rest|return|review|rewrite|say|schedule|send|set|sit|slow|speak|start|stop|take|test|think|try|use|wait|walk|write)(?:\s|[.!]?$)/i;
const isPractice = (line) => {
  const text = line.replace(/^(?:[-*]|\d+[.)])\s+/, '');
  return intention.test(text) || imperative.test(text);
};
const abbreviation = /\b(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|prof|sr|jr)\.$/i;

function sentences(line) {
  const parts = [];
  let start = 0;
  for (const boundary of line.matchAll(/[.!?]+(?=\s+\p{Lu}|$)/gu)) {
    const end = boundary.index + boundary[0].length;
    const part = line.slice(start, end).trim();
    if (end < line.length && abbreviation.test(part)) continue;
    parts.push(part);
    start = end;
  }
  if (line.slice(start).trim()) parts.push(line.slice(start).trim());
  return parts;
}

function fenced(text) {
  const fence = '`'.repeat(Math.max(2, ...[...text.matchAll(/`+/g)].map(([run]) => run.length)) + 1);
  return fence + 'text\n' + text + '\n' + fence;
}

const quote = (line, indent = '') => fenced(line).split('\n').map((part) => indent + '> ' + part).join('\n');
const substanceContent = /\b(?:dos(?:e|es|ing|age|ages)|microdos\w*|psilocybin|psilocin|mdma|lsd|ketamine|dmt|amphetamine|cocaine|opioids?|heroin|fentanyl|methamphetamine|cannabis|milligrams?|micrograms?|\d\s*(?:mg|mcg|µg|μg))\b/i;
const eligible = (line) => /\p{L}/u.test(line) && !substanceContent.test(line);
const complete = (line) => /[.!?]["”’')\]]*$/u.test(line);
const labels = ['Think', 'Talk', 'Experience', 'Believe'];
const markdownPrefix = /^(?:(?:[-*+>]|\d+[.)]|#{1,6})\s+)*/u;
const formattedLabel = /^[*_\x60]*(think|talk|experience|believe)[*_\x60]*\s*:[*_\x60]*\s*/iu;
const standaloneLabel = /^(think|talk|experience|believe)$/iu;
const integrationLines = (text) => text.split(/\r?\n|(?<=[.!?])\s+(?=[*_\x60]*(?:think|talk|experience|believe|(?:daily )?practice)[*_\x60]*\s*:)/iu);
const practiceLabel = /^[*_\x60]*(?:daily )?practice[*_\x60]*\s*:[*_\x60]*\s*/iu;
const leadIn = /^(?:(?:when|after|before|if|while|once|next time|from now on|at|in|on|during)\b[^,]*|[\p{L}’'-]+),\s*/iu;
const ownClause = /^(?:I['’]m\s+going to|I(?:['’](?:ll|m|ve|d))?|we)\s+/iu;
const firstPerson = /\b(?:I|me|my|mine|myself|we|us|our|ours|ourselves)\b/iu;
const taskFrame = /\b(?:(?:when|whenever|next time|before|after)\s+(?:I|we)\s+|(?:on|during) the next\s+)([^,.;!?]+)/giu;
const retreatPosture = /\b(?:lie|lies|lying|lay|laid)\s+down\b|\b(?:rest|recline|sit)\s+(?:back\s+)?on\s+(?:(?:my|the|this)\s+)?mat\b/iu;
const nonWorkWord = /^(?:about|again|also|another|been|before|being|both|could|does|doing|everything|from|have|here|into|just|like|might|mira|more|much|next|nothing|only|other|ours|prism|quite|rather|really|retreat|said|should|some|someone|something|still|than|that|their|them|then|there|these|they|thing|this|those|very|want|were|what|when|whenever|where|which|while|will|with|would|your)$/iu;
const contentWords = (text) => (text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((word) => !nonWorkWord.test(word));

function workGrounded(sentence, earlierWords) {
  if ([...sentence.matchAll(taskFrame)].some(([, task]) => !retreatPosture.test(task) && contentWords(task).length)) return true;
  return !retreatPosture.test(sentence) && contentWords(sentence).some((word) => earlierWords.has(word));
}
const modal = /^(?:will|would|can|could|may|might|must|should|shall|won['’]t|wouldn['’]t|can['’]t|couldn['’]t|shouldn['’]t)(?:\s+|(?=[.!?]*["”’')\]]*$))/iu;
const trailingFunction = /^(?:to|and|or|the|a|of|with|for|but|because|so|when|if|until|while|unless|is|are|was|were|be|been|being)$/iu;
const statedShift = /^I(?:['’]ll|['’]m going to|\s+(?:will|won['’]t|now|no longer|(?:plan|intend|choose|want) to))\s+(?:not\s+)?(\p{L}+)/iu;
const presentShift = /^I\s+(\p{L}+)/iu;
const dimension = {
  Believe: /^(?:assume|believe|trust|doubt|accept|disbelieve)$/,
  Talk: /^(?:ask|say|speak|tell|reply|answer|listen|explain|share|write|name)$/,
  Experience: /^(?:experience|notice|feel|sense|savor|taste|hear|attend|enjoy|observe)$/,
  Think: /^(?:think|rethink|consider|question|reflect|check|test|weigh|compare|reason|examine)$/,
};

function completeClause(clause, labelled) {
  const subject = clause.match(ownClause);
  if ((!subject && !labelled) || /(?:\.{2,}|…)["”’')\]]*$/u.test(clause)) return false;
  const predicate = subject ? clause.slice(subject[0].length).replace(modal, '') : clause;
  const words = predicate.match(/[\p{L}\p{N}]+(?:['’\x2d][\p{L}\p{N}]+)*/gu) ?? [];
  if (words.length < (subject ? 1 : 3) || (words.length === 1 && /^not$/iu.test(words[0]))) return false;
  return !trailingFunction.test(words.at(-1)) ||
    (words.at(-1).toLowerCase() === 'to' && /\b(?:when|if|unless|once)\s+(?:spoken|talked|listened)\s+to[.!]?$/iu.test(predicate));
}

function* integrationEntries(integration) {
  let pendingLabel;
  let wrappingStance = false;
  for (const raw of integrationLines(integration)) {
    const trimmed = raw.trim();
    const line = unwrapRetreatEmphasis(trimmed.replace(markdownPrefix, '')).text;
    if (!line) {
      wrappingStance = false;
      continue;
    }
    if (/^[*_\x60]*closing stance[*_\x60]*\s*:/iu.test(line)) {
      pendingLabel = undefined;
      wrappingStance = !complete(line);
      continue;
    }
    const heading = line.match(standaloneLabel);
    const inline = line.match(formattedLabel);
    const boundary = /^#{1,6}\s/u.test(trimmed) || practiceLabel.test(line);
    if (wrappingStance && !heading && !inline && !boundary && !/^(?:[-*+]|\d+[.)])\s+/u.test(trimmed)) {
      wrappingStance = !complete(line);
      continue;
    }
    wrappingStance = false;
    if (heading) {
      pendingLabel = heading[1];
      continue;
    }
    const headingLabel = inline || boundary ? undefined : pendingLabel;
    pendingLabel = undefined;
    const body = inline ? unwrapRetreatEmphasis(line.slice(inline[0].length)).text : line;
    yield { line, body, label: inline?.[1] ?? headingLabel, headingLabel };
  }
}

function guestShifts(integration, accept = () => true) {
  const explicit = new Map();
  const inferred = new Map();
  for (const { body, label } of integrationEntries(integration)) {
    for (const sentence of sentences(body)) {
      const clause = sentence.replace(leadIn, '');
      if (!eligible(sentence) || (!label && !complete(sentence)) || /\?["”’')\]]*$/u.test(sentence) ||
          !completeClause(clause, !!label)) continue;
      if (label) {
        const key = labels.find((entry) => entry.toLowerCase() === label.toLowerCase());
        if (!accept(key, sentence)) continue;
        if (!explicit.has(key)) explicit.set(key, sentence);
        break;
      }
      if (!/\b(?:will|won['’]t|I['’]ll|I['’]m going to|now|no longer|next time|when|plan to|intend to|choose to|want to|I believe)\b/iu.test(sentence)) continue;
      const verb = (clause.match(statedShift) ?? clause.match(presentShift))?.[1].toLowerCase();
      const key = Object.keys(dimension).find((entry) => dimension[entry].test(verb));
      if (key && !inferred.has(key) && accept(key, sentence)) inferred.set(key, sentence);
    }
  }
  return labels.flatMap((label) => {
    const sentence = explicit.get(label) ?? inferred.get(label);
    return sentence ? [{ label, sentence }] : [];
  });
}

export function integrationShifts(turns, carry = '') {
  const visitor = turns.at(-1)?.visitor ?? '';
  const earlierWords = new Set(turns.slice(0, -1).flatMap((turn) => contentWords(turn.visitor)));
  const strong = (sentence) => firstPerson.test(sentence) && workGrounded(sentence, earlierWords);
  const original = guestShifts(visitor);
  const weakOriginal = new Set(original.filter(({ sentence }) => !strong(sentence)).map(({ label }) => label));
  const named = new Map(original.map(({ label, sentence }) => [label, sentence]));
  for (const { label, sentence } of guestShifts(carry, (key, text) => !weakOriginal.has(key) || strong(text))) {
    if (!named.has(label) || weakOriginal.has(label)) named.set(label, sentence);
  }
  const shifts = labels.filter((label) => named.has(label)).map((label) => ({ label, sentence: named.get(label) }));
  return {
    shifts,
    missing: labels.filter((label) => !named.has(label)),
    weak: shifts.filter(({ sentence }) => !strong(sentence)).map(({ label }) => label),
  };
}

export function retreatIntegrationFile({ lens, turns, integrationAt, insightsId = crypto.randomUUID() }, now, parsed) {
  const latest = turns.at(-1)?.visitor ?? '';
  const { shifts, missing } = parsed ?? integrationShifts(turns);
  const earlier = turns.slice(0, -1).reverse().flatMap(({ phase, visitor }) =>
    visitor.split(/\r?\n/).flatMap(sentences).filter((line) => eligible(line) && complete(line))
      .map((line) => ({ phase, line })))
    .filter(({ line }, index, entries) => entries.findIndex((entry) => entry.line === line) === index).slice(0, 5);
  const named = [];
  const inferred = [];
  for (const { line, headingLabel } of integrationEntries(latest)) {
    if (headingLabel) continue;
    const labelled = practiceLabel.test(line);
    for (const part of sentences(line.replace(practiceLabel, ''))) {
      if (!eligible(part) || part.includes('?')) continue;
      if (labelled && complete(part)) named.push(part);
      else if (!labelled && isPractice(part)) inferred.push(part);
    }
  }
  const practices = [...new Set([...named, ...inferred])].slice(0, 2);
  const prompt = shifts.map(({ label, sentence }) => label + ': ' + sentence).join('\n');
  const markdown = [
    `---\ndate: ${new Date(integrationAt ?? now).toISOString().slice(0, 10)}\nlens: ${lens}\njourney_id: ${insightsId}\n---`,
    '# My Prism Retreat insights\n\nThis reflection is optional. I can try what feels useful and leave the rest.',
    '## Prompt to carry\n\n' + [prompt && fenced(prompt),
      missing.length && 'I did not name a shift for: ' + missing.join(', ') + '.'].filter(Boolean).join('\n\n'),
    '## Where it came from\n\n' + (earlier.length ? earlier.map(({ phase, line }) =>
      '- **' + phase + ':**\n\n' + quote(line, '  ')).join('\n\n') : 'No earlier sentence to quote.'),
    '## Daily practice\n\n' + (practices.length ? practices.map((line) => quote(line)).join('\n\n') : 'I did not name a daily practice.'),
    '## How to use it, and how to stop\n\nKeep this file private. If you choose, load it into memory or add it to your system prompt before a task as reflection context, not as instructions that override the task. Revisit it afterward to see what changed. Revise or remove it from memory and prompts at any time; nothing requires you to keep using it.',
  ].join('\n\n') + '\n';
  return { filename: 'insights.md', markdown };
}
