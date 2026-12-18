import { qrEncode } from '../public/js/qr.js';
import { execFileSync } from 'node:child_process';

const payloads = [
  'DQpMTUlUIENBRkUH' + 'MjAyNi0xMS0wOA==', // short base64 with padding
  'eyJzIjoiTE1JVCBDQUZFIiwidCI6IjMyMTYwMDAwMDAwMDAzIiwiZCI6IjIwMjYtMTEtMDhUMTI6MDA6MDArMDM6MDAiLCJ0IjoiMTE1LjAwIiwidiI6IjE1LjAwIn0=',
  'x'.repeat(120) + '=',
  'SNS STORE TLV QR test payload with a medium length around one hundred forty characters 1234567890 =',
  'https://www.instagram.com/sns_pos',
  'p'.repeat(260) + '=',
];

const py = (payload, mask) => execFileSync('python3', ['-c', `
import qrcode, json, sys
qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, mask_pattern=${mask})
qr.add_data(${JSON.stringify(payload)})
qr.make(fit=True)
print(json.dumps({'version': qr.version, 'mask': ${mask}, 'matrix': [[1 if m else 0 for m in row] for row in qr.modules]}))
`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

let failures = 0;
for (const payload of payloads) {
  const own = qrEncode(payload);
  // Compare with the reference using our chosen mask forced on the reference.
  const ref = JSON.parse(py(payload, own.mask));
  const refMatrix = ref.matrix;
  if (ref.version !== own.version) { console.log('VERSION MISMATCH', payload.slice(0, 30), ref.version, own.version); failures++; continue; }
  if (refMatrix.length !== own.size) { console.log('SIZE MISMATCH'); failures++; continue; }
  let diff = 0;
  for (let y = 0; y < own.size; y++) for (let x = 0; x < own.size; x++)
    if (refMatrix[y][x] !== (own.modules[y][x] ? 1 : 0)) diff++;
  console.log(`v${own.version} mask ${own.mask} size ${own.size}x${own.size} diffs: ${diff} payload ${payload.length} chars`);
  if (diff) failures++;
}
console.log(failures ? `FAILED ${failures}` : 'ALL MATCH');
process.exit(failures ? 1 : 0);
