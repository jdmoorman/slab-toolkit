import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_GRADERS,
  DEFAULT_GRADERS,
  DEFAULT_SETTINGS,
  GRADERS,
  GRADER_MAP,
  PSA_CERT_URL_RE,
  buildCardLadderTarget,
  cardLadderCertGrader,
  certFromBarcode,
  certsFromLabelledText,
  cleanCardQuery,
  fmtMoney,
  fmtSoldDate,
  imageIdsIn,
  isValidCardLadderCert,
  matchedKnownGraders,
  nonEnglishLang,
  parseBarcode,
  parseCert,
  shortGraderName,
} from '../src/config.js';

describe('config: GRADERS and URL builders', () => {
  it('defines PSA, TAG, CGC, ACE with PSA defaulting on, borderPx defaulting to 0, centeringGuides defaulting to false, and /psa cert URL', () => {
    assert.deepEqual(GRADERS.map((g) => g.id), ['PSA', 'TAG', 'CGC', 'ACE']);
    assert.deepEqual(DEFAULT_GRADERS, { PSA: true, TAG: false, CGC: false, ACE: false });
    assert.deepEqual(ALL_GRADERS, { PSA: true, TAG: true, CGC: true, ACE: true });
    assert.equal(DEFAULT_SETTINGS.borderPx, 0);
    assert.equal(DEFAULT_SETTINGS.centeringGuides, false);
    assert.equal(GRADER_MAP.PSA.certUrl('12345678'), 'https://www.psacard.com/cert/12345678/psa');
    assert.equal(GRADER_MAP.PSA.certUrl('123456789'), 'https://www.psacard.com/cert/123456789/psa');
    assert.equal(GRADER_MAP.TAG.certUrl('A1234567'), 'https://my.taggrading.com/card/A1234567');
    assert.equal(GRADER_MAP.CGC.certUrl('4012345678'), 'https://www.cgccards.com/certlookup/4012345678/');
    assert.equal(GRADER_MAP.ACE.certUrl('123456'), 'https://acegrading.com/cert/123456');
  });

  it('matches grader title regexes without false positives (TAG TEAM / ACE SPEC)', () => {
    assert.deepEqual(matchedKnownGraders('Charizard PSA 10 Gem Mint'), ['PSA']);
    assert.deepEqual(matchedKnownGraders('Pikachu TAG 10 Pristine'), ['TAG']);
    assert.deepEqual(matchedKnownGraders('Pikachu & Zekrom GX Tag Team'), []);
    assert.deepEqual(matchedKnownGraders('Umbreon CGC 9.5'), ['CGC']);
    assert.deepEqual(matchedKnownGraders('Mewtwo ACE 10 Graded'), ['ACE']);
    assert.deepEqual(matchedKnownGraders('Prime Catcher ACE SPEC Trainer'), []);
    assert.deepEqual(matchedKnownGraders('Pop 5 ACE Charizard'), ['ACE']);
  });
});

describe('config: barcode and cert parsing', () => {
  it('PSA_CERT_URL_RE matches bare cert/ and psacard.com/cert/ URLs', () => {
    assert.equal('https://www.psacard.com/cert/12345678/psa'.match(PSA_CERT_URL_RE)?.[1], '12345678');
    assert.equal('cert/9876543210'.match(PSA_CERT_URL_RE)?.[1], '9876543210');
    assert.equal('https://example.com/cert/12345'.match(PSA_CERT_URL_RE), null);
  });

  it('parseBarcode classifies URLs and numeric payloads while rejecting leading-zero 9-digit PSA collisions', () => {
    assert.deepEqual(parseBarcode('https://www.psacard.com/cert/123456789/psa'), { grader: 'PSA', cert: '123456789' });
    assert.deepEqual(parseBarcode('https://my.taggrading.com/card/a1234567'), { grader: 'TAG', cert: 'A1234567' });
    assert.deepEqual(parseBarcode('https://www.cgccards.com/certlookup/4012345678/'), { grader: 'CGC', cert: '4012345678' });
    assert.deepEqual(parseBarcode('https://acegrading.com/verify/654321'), { grader: 'ACE', cert: '654321' });
    assert.deepEqual(parseBarcode('12345678'), { grader: 'PSA', cert: '12345678' });
    assert.deepEqual(parseBarcode('123456789'), { grader: 'PSA', cert: '123456789' });
    assert.equal(parseBarcode('036685012', { PSA: true }), null);
    assert.deepEqual(parseBarcode('4012345678', ALL_GRADERS), { grader: 'CGC', cert: '4012345678' });
    assert.deepEqual(parseBarcode('123456', { ACE: true }), { grader: 'ACE', cert: '123456' });
    assert.equal(parseBarcode('123456', { PSA: true, ACE: true }), null);
    assert.equal(parseBarcode(''), null);
  });

  it('certFromBarcode returns cert string or null', () => {
    assert.equal(certFromBarcode('12345678'), '12345678');
    assert.equal(certFromBarcode('https://my.taggrading.com/card/B7654321'), 'B7654321');
    assert.equal(certFromBarcode('not-a-cert'), null);
  });

  it('certsFromLabelledText extracts explicit and allowed grader certs from text', () => {
    assert.deepEqual(
      certsFromLabelledText('Charizard PSA 10 Cert #87654321', { PSA: true }),
      { g: 'PSA', c: ['87654321'] },
    );
    assert.deepEqual(
      certsFromLabelledText('Certification Number: a7654321', ALL_GRADERS),
      { g: 'TAG', c: ['A7654321'] },
    );
    assert.deepEqual(
      certsFromLabelledText('Cert No. 4012345678', ALL_GRADERS),
      { g: 'CGC', c: ['4012345678'] },
    );
    assert.deepEqual(
      certsFromLabelledText('Cert #123456', { ACE: true }, 'ACE'),
      { g: 'ACE', c: ['123456'] },
    );
    assert.deepEqual(
      certsFromLabelledText('Certification Number: 1234567890', { PSA: true }, 'PSA'),
      { g: 'PSA', c: ['1234567890'] },
    );
    assert.deepEqual(certsFromLabelledText('No cert listed here', ALL_GRADERS), { g: null, c: [] });
  });
});

describe('config: Card Ladder & formatting helpers', () => {
  it('cleanCardQuery strips grader/grade/noise and appends requested grader + grade', () => {
    assert.equal(
      cleanCardQuery('2023 Pokemon TCG Charizard ex PSA 10 Gem Mint Cert #12345678!!', 'PSA', '10'),
      '2023 Charizard ex PSA 10',
    );
    assert.equal(cleanCardQuery('Umbreon VMAX 215/203 CGC 9.5 Pop 42', 'PSA', '9'), 'Umbreon VMAX 215/203 PSA 9');
  });

  it('cardLadderCertGrader and isValidCardLadderCert validate supported graders', () => {
    assert.equal(cardLadderCertGrader('PSA'), 'psa');
    assert.equal(cardLadderCertGrader('CSG'), 'cgc');
    assert.equal(cardLadderCertGrader('BGS'), 'beckett');
    assert.equal(cardLadderCertGrader('SGC'), 'sgc');
    assert.equal(cardLadderCertGrader('TAG'), null);
    assert.equal(cardLadderCertGrader('ACE'), null);

    assert.equal(isValidCardLadderCert('psa', '12345678'), true);
    assert.equal(isValidCardLadderCert('psa', '123456789'), true);
    assert.equal(isValidCardLadderCert('psa', '1234567'), false);
    assert.equal(isValidCardLadderCert('cgc', '4012345678'), true);
    assert.equal(isValidCardLadderCert('beckett', '0012345678'), true);
    assert.equal(isValidCardLadderCert('sgc', '1234-567'), true);
    assert.equal(isValidCardLadderCert('sgc', '---'), false);
  });

  it('buildCardLadderTarget returns cert mode with psa_cf_profile=1 or falls back to ?q=', () => {
    const psaTarget = buildCardLadderTarget({ certs: ['123456789'], grader: 'PSA' }, 'PSA', 'Charizard PSA 10');
    assert.deepEqual(psaTarget, {
      mode: 'cert',
      cert: '123456789',
      grader: 'psa',
      displayGrader: 'PSA',
      url: 'https://app.cardladder.com/sales-history?cert=123456789&grader=psa&psa_cf_profile=1',
    });

    // Multiple certs fall back to query mode
    const multiTarget = buildCardLadderTarget({ certs: ['12345678', '87654321'], grader: 'PSA' }, 'PSA', 'Lot PSA 10');
    assert.equal(multiTarget.mode, 'query');
    assert.equal(multiTarget.url, 'https://app.cardladder.com/sales-history?q=Lot%20PSA%2010');

    // Unsupported Card Ladder cert grader (TAG) falls back to query mode
    const tagTarget = buildCardLadderTarget({ certs: ['A1234567'], grader: 'TAG' }, 'TAG', 'Pikachu TAG 10');
    assert.equal(tagTarget.mode, 'query');
    assert.equal(tagTarget.url, 'https://app.cardladder.com/sales-history?q=Pikachu%20TAG%2010');

    // Empty query falls back to base URL
    const emptyTarget = buildCardLadderTarget({ certs: [] }, null, '');
    assert.equal(emptyTarget.url, 'https://app.cardladder.com/sales-history');
  });

  it('detects non-English languages and normalizes jp/jpn to Japanese', () => {
    assert.equal(nonEnglishLang('Pikachu Promo Japanese PSA 10'), 'Japanese');
    assert.equal(nonEnglishLang('Charizard JPN 151'), 'Japanese');
    assert.equal(nonEnglishLang('Mew JP Exclusive'), 'Japanese');
    assert.equal(nonEnglishLang('Umbreon Korean Eevee Heroes'), 'Korean');
    assert.equal(nonEnglishLang('Blastoise French Base Set'), 'French');
    assert.equal(nonEnglishLang('Charizard Base Set English PSA 9'), null);
  });

  it('parses image IDs, certs, grader names, money, and dates', () => {
    assert.deepEqual(
      imageIdsIn('https://i.ebayimg.com/images/g/abcDEF~1/s-l500.webp https://i.ebayimg.com/00/s/MTYwMA==/z/xyz_9876/foo.jpg https://i.ebayimg.com/images/g/abcDEF~1/s-l1600.jpg'),
      ['abcDEF~1', 'xyz_9876'],
    );
    assert.equal(parseCert('12,345,678'), 12345678);
    assert.equal(parseCert(''), null);
    assert.equal(shortGraderName('Professional Sports Authenticator (PSA)', null), 'PSA');
    assert.equal(shortGraderName('', '275015'), 'CGC');
    assert.equal(fmtMoney(1234.6, 'USD'), '$1,235');
    assert.equal(fmtMoney(0), '—');
    assert.equal(fmtSoldDate('2026-03-05T14:00:00Z'), 'Mar 5, 2026');
  });
});
