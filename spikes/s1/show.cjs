// Pretty-prints the S1RESULT line from stdin (helper for one-off runs).
let s = '';
process.stdin.on('data', (d) => (s += d)).on('end', () => {
  const l = s.split('\n').find((x) => x.startsWith('S1RESULT '));
  console.log(l ? JSON.stringify(JSON.parse(l.slice(9)), null, 1) : s.slice(-3000));
});
