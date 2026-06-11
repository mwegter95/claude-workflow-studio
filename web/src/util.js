export function fmtTokens(n) {
  if (!n) return "0";
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k";
  return String(n);
}

export function fmtCost(usd) {
  if (usd == null) return "$0.00";
  return "$" + Number(usd).toFixed(usd < 1 ? 4 : 2);
}
