import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BOOKING_POLICY,
  changeDeadline,
  earliestBookableStart,
  earliestChangeableStart,
  isChangeWindowOpen,
} from './policy.js';
import { localDateTimeToUtc, toLocalTime } from './time.js';

const start = localDateTimeToUtc('2026-12-24', '10:00');
const deadline = changeDeadline(start).getTime();

describe('change cutoff', () => {
  it.each([
    ['one minute before the deadline', -60_000, true],
    ['one millisecond before the deadline', -1, true],
    ['exactly at the deadline', 0, true],
    ['one millisecond after the deadline', 1, false],
    ['at the start time', BOOKING_POLICY.changeCutoffMinutes * 60_000, false],
    ['after the start time', BOOKING_POLICY.changeCutoffMinutes * 60_000 + 1, false],
  ])('%s', (_label, offset, open) => {
    const now = new Date(deadline + offset);
    expect(isChangeWindowOpen(start, now)).toBe(open);
    // The SQL form of the rule must agree with the in-memory form at every boundary.
    expect(start >= earliestChangeableStart(now)).toBe(open);
  });
});

describe('booking lead time', () => {
  it('allows a slot that starts exactly at the lead time and rejects an earlier one', () => {
    const now = new Date(start.getTime() - BOOKING_POLICY.bookingLeadMinutes * 60_000);
    expect(start >= earliestBookableStart(now)).toBe(true);
    expect(start >= earliestBookableStart(new Date(now.getTime() + 1))).toBe(false);
  });
});

describe('knowledge base states the enforced policy', () => {
  const root = fileURLToPath(new URL('../../../data/knowledge-base/general/', import.meta.url));
  const docs = readdirSync(root).map((file) => ({
    file,
    text: readFileSync(`${root}${file}`, 'utf8'),
  }));
  const minutesIn = (pattern: RegExp) =>
    docs.flatMap(({ file, text }) =>
      [...text.matchAll(pattern)].map((m) => ({ file, minutes: Number(m[1]), hours: m[2] })),
    );

  it.each([
    ['en', /until (\d+) minutes \((\d+) hours\) before/g],
    ['vi', /cho tới (\d+) phút \((\d+) giờ\) trước/g],
  ])('cutoff in %s documents', (language, pattern) => {
    const statements = minutesIn(pattern);
    const files = new Set(statements.map((s) => s.file));
    for (const topic of ['cancellation-policy', 'rescheduling', 'booking-procedure'])
      expect(files).toContain(`${topic}.${language}.md`);
    for (const s of statements) {
      expect(s.minutes, s.file).toBe(BOOKING_POLICY.changeCutoffMinutes);
      expect(Number(s.hours) * 60, s.file).toBe(BOOKING_POLICY.changeCutoffMinutes);
    }
  });

  it.each([
    ['cancellation-policy.en.md', /appointment at (\d\d:\d\d), the last moment .* is (\d\d:\d\d)/],
    [
      'cancellation-policy.vi.md',
      /lịch hẹn lúc (\d\d:\d\d), thời điểm muộn nhất .* là (\d\d:\d\d)/,
    ],
  ])('the worked example in %s matches the rule', (file, pattern) => {
    const match = pattern.exec(docs.find((d) => d.file === file)!.text)!;
    const example = localDateTimeToUtc('2026-12-24', match[1]!);
    expect(toLocalTime(changeDeadline(example))).toBe(match[2]);
    expect(isChangeWindowOpen(example, localDateTimeToUtc('2026-12-24', match[2]!))).toBe(true);
  });
});
