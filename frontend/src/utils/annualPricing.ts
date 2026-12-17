const percent = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

export function annualPricing(monthlyCents: number, annualEquivalentCents: number) {
  const total = annualEquivalentCents * 12;
  const savings = monthlyCents > 0 && annualEquivalentCents > 0
    ? Math.max(0, monthlyCents * 12 - total)
    : 0;
  const tenths = savings > 0
    ? Math.floor((monthlyCents - annualEquivalentCents) * 1000 / monthlyCents)
    : 0;

  return { total, savings, discount: tenths > 0 ? `${percent.format(tenths / 10)}%` : null };
}

export function annualEquivalentFromDiscount(monthlyCents: number, input: string) {
  const value = input.trim();
  if (!/^\d{1,3}(?:[,.]\d{1,2})?$/.test(value) || monthlyCents <= 0) return null;
  const hundredths = Math.round(Number(value.replace(',', '.')) * 100);
  if (hundredths >= 10000) return null;

  const result = Math.round(monthlyCents * (10000 - hundredths) / 10000);
  return result > 0 ? result : null;
}
