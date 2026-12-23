/**
 * Build numbers written as "#N" in a cause description. Jenkins formats some numbers with
 * localized decimal digits and grouping ("#1’234", "#١٬٢٣٤"), so normalize digits and drop
 * grouping separators between them before comparing.
 */
export function referencedBuildNumbers(description: string | undefined): number[] {
  const numbers: number[] = [];
  const normalized = (description ?? "").replace(/\p{Decimal_Number}/gu, (digit) => {
    const codePoint = digit.codePointAt(0) as number;
    let start = codePoint;
    // Unicode decimal digits form consecutive sets of 0–9; some sets are adjacent.
    while (/\p{Decimal_Number}/u.test(String.fromCodePoint(start - 1))) {
      start -= 1;
    }
    return String((codePoint - start) % 10);
  });
  for (const match of normalized.matchAll(/#(\d(?:[\d,.'\u2019\u066c\p{Zs}]*\d)?)/gu)) {
    numbers.push(Number.parseInt(match[1].replace(/\D/g, ""), 10));
  }
  return numbers;
}

export function exactBuildNumber(source: string | undefined) {
  if (
    !source ||
    !/^#\p{Decimal_Number}(?:[\p{Decimal_Number},.'\u2019\u066c\p{Zs}]*\p{Decimal_Number})?$/u.test(
      source
    )
  )
    return;
  return referencedBuildNumbers(source)[0];
}
