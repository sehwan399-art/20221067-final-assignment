import { execFile } from 'node:child_process';
import { PlanError } from './plan.mjs';

const pngSignature = Buffer.from([137,80,78,71,13,10,26,10]);
const pixelLimit = 4_000_000;

export function localOcr() {
  let processing = false;
  return async data => {
    if (data.length < 33 || !data.subarray(0,8).equals(pngSignature) || data.toString('ascii',12,16) !== 'IHDR') {
      throw new PlanError('ocr_invalid_image');
    }
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    if (!width || !height || width * height > pixelLimit) throw new PlanError('ocr_invalid_image');
    if (processing) throw new PlanError('ocr_busy');
    processing = true;
    try {
      return await new Promise((resolve,reject) => {
        const child = execFile('tesseract',['stdin','stdout','-l','kor+eng','--psm','11'],{
          timeout:25000, maxBuffer:500000, encoding:'utf8', env:{ ...process.env, OMP_THREAD_LIMIT:'1' },
        }, (error,stdout) => {
          if (error) reject(new PlanError('ocr_unavailable'));
          else resolve(stdout.trim().slice(0,30000));
        });
        child.stdin.on('error',() => {});
        child.stdin.end(data);
      });
    } finally { processing = false; }
  };
}
