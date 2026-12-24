import { S3Client, PutObjectCommand, CreateBucketCommand, HeadBucketCommand, GetObjectCommand } from "@aws-sdk/client-s3";

const protocol = process.env.MINIO_USE_SSL === "true" ? "https" : "http";
const endpoint = `${protocol}://${process.env.MINIO_ENDPOINT ?? "127.0.0.1"}:${process.env.MINIO_PORT ?? "9000"}`;
const bucket = process.env.MINIO_BUCKET ?? "xingmai-assets";

export const s3Client = new S3Client({
  region: "us-east-1",
  endpoint,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY ?? "xingmai_minio",
    secretAccessKey: process.env.MINIO_SECRET_KEY ?? "xingmai_minio_2027",
  },
});

let bucketReady = false;

export async function ensureBucket(): Promise<void> {
  if (bucketReady) return;
  try {
    await s3Client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    try {
      await s3Client.send(new CreateBucketCommand({ Bucket: bucket }));
    } catch {
      // auto-created or already exists
    }
  }
  bucketReady = true;
}

export async function uploadAssetBuffer(input: {
  key: string;
  body: Buffer;
  contentType: string;
}): Promise<{ key: string; url: string; proxyUrl: string }> {
  await ensureBucket();
  await s3Client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: input.key,
      Body: input.body,
      ContentType: input.contentType,
    })
  );
  const publicBase = process.env.MINIO_PUBLIC_URL ?? `${endpoint}/${bucket}`;
  return {
    key: input.key,
    url: `${publicBase}/${input.key}`,
    proxyUrl: `/api/internal/assets/${encodeURIComponent(input.key)}`,
  };
}

export async function getAssetBuffer(key: string): Promise<{ body: Buffer; contentType: string }> {
  const res = await s3Client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const chunks: Uint8Array[] = [];
  if (res.Body) {
    for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }
  }
  return {
    body: Buffer.concat(chunks),
    contentType: res.ContentType ?? "application/octet-stream",
  };
}
