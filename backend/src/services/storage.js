'use strict';
const crypto = require('node:crypto');
function aws(){return require('@aws-sdk/client-s3');}
function presigner(){return require('@aws-sdk/s3-request-presigner');}

function configured() { return Boolean(process.env.S3_BUCKET && process.env.S3_ACCESS_KEY && process.env.S3_SECRET_KEY); }
function client() {
  if (!configured()) throw new Error('Object storage is not configured');
  const endpoint = process.env.S3_ENDPOINT || undefined;
  if (process.env.NODE_ENV === 'production' && endpoint && !endpoint.startsWith('https://'))
    throw new Error('Production S3_ENDPOINT must use HTTPS');
  const {S3Client}=aws(); return new S3Client({ region: process.env.S3_REGION || 'auto', endpoint,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY } });
}
function objectKey({workspaceId, documentId, version=1, sha256, ext='bin', date=new Date()}) {
  if (![workspaceId,documentId,sha256].every(Boolean) || !/^[a-f0-9]{64}$/i.test(sha256)) throw new Error('Invalid object key context');
  return `ws/${workspaceId}/${date.getUTCFullYear()}/${String(date.getUTCMonth()+1).padStart(2,'0')}/${documentId}/${version}/${sha256}.${String(ext).replace(/[^a-z0-9]/gi,'').toLowerCase() || 'bin'}`;
}
async function putImmutable(buffer, ctx) {
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const key = objectKey({...ctx,sha256:hash});
  const {PutObjectCommand,HeadObjectCommand}=aws(); const s3 = client();
  try { await s3.send(new HeadObjectCommand({Bucket:process.env.S3_BUCKET,Key:key})); throw new Error('Immutable object already exists'); }
  catch (e) { if (e.message === 'Immutable object already exists') throw e; if (e.$metadata?.httpStatusCode !== 404 && e.name !== 'NotFound' && e.name !== 'NoSuchKey') throw e; }
  await s3.send(new PutObjectCommand({Bucket:process.env.S3_BUCKET,Key:key,Body:buffer,ContentType:ctx.contentType || 'application/octet-stream',ServerSideEncryption:'AES256',Metadata:{sha256:hash},IfNoneMatch:'*'}));
  return {key,bucket:process.env.S3_BUCKET,sha256:hash,sizeBytes:buffer.length};
}
async function putQuarantine(buffer,ctx){const {PutObjectCommand}=aws();const s3=client();const hash=crypto.createHash('sha256').update(buffer).digest('hex');const key=`quarantine/${ctx.workspaceId}/${ctx.documentId}/${hash}`;await s3.send(new PutObjectCommand({Bucket:process.env.S3_BUCKET,Key:key,Body:buffer,ContentType:'application/octet-stream',ServerSideEncryption:'AES256',Metadata:{sha256:hash,quarantined:'true'},IfNoneMatch:'*'}));return {key,bucket:process.env.S3_BUCKET,sha256:hash,sizeBytes:buffer.length};}
async function probe(){const {HeadBucketCommand}=aws();await client().send(new HeadBucketCommand({Bucket:process.env.S3_BUCKET}));return true;}
async function signedDownload(key, expiresIn=300) {
  if (!key || !key.startsWith('ws/')) throw new Error('Invalid object key');
  const {GetObjectCommand}=aws();const {getSignedUrl}=presigner();return getSignedUrl(client(),new GetObjectCommand({Bucket:process.env.S3_BUCKET,Key:key}),{expiresIn:Math.min(900,Math.max(30,expiresIn))});
}
module.exports={configured,objectKey,putImmutable,putQuarantine,probe,signedDownload};
