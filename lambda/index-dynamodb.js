// Handler API tiket di Lambda dengan DynamoDB (AWS SDK v3 bawaan runtime).
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient, PutCommand, ScanCommand, UpdateCommand, DeleteCommand,
} = require('@aws-sdk/lib-dynamodb');
const { randomUUID, createHash, timingSafeEqual } = require('crypto');

// Kredensial AWS otomatis dari IAM role Lambda.
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE = process.env.TABLE_NAME;
const API_KEY = process.env.API_KEY;
const TYPES = ['regular', 'vip'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? '' : JSON.stringify(body),
});

// Bandingkan hash x-api-key dengan timingSafeEqual agar tidak bocor lewat waktu respons.
const sha256 = (value) => createHash('sha256').update(value).digest();
const isAuthorized = (event) =>
  timingSafeEqual(sha256(String((event.headers || {})['x-api-key'] || '')), sha256(API_KEY));

function validateTicket({ buyer_name, type, price }) {
  if (typeof buyer_name !== 'string' || !buyer_name.trim()) return 'buyer_name wajib diisi';
  if (!TYPES.includes(type)) return `type harus salah satu dari: ${TYPES.join(', ')}`;
  if (!Number.isInteger(price) || price < 0) return 'price harus bilangan bulat >= 0';
  return null;
}

// Semua route masuk ke satu fungsi, jadi method dan path dicocokkan manual.
function route(event) {
  const method = event.requestContext && event.requestContext.http
    ? event.requestContext.http.method : event.httpMethod;
  const path = (event.rawPath || event.path || '/').replace(/\/+$/, '') || '/';
  if (path === '/api/tickets') return { key: `${method} /api/tickets` };
  const m = path.match(/^\/api\/tickets\/([^/]+)$/);
  if (m) return { key: `${method} /api/tickets/{id}`, id: decodeURIComponent(m[1]) };
  return { key: `${method} ${path}` };
}

function parseBody(event) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  return JSON.parse(raw);
}

// Scan DynamoDB dibatasi 1 MB per halaman, jadi diulang sampai data habis.
async function listTickets() {
  const items = [];
  let start;
  do {
    const r = await db.send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey: start }));
    items.push(...(r.Items || []));
    start = r.LastEvaluatedKey;
  } while (start);
  return items.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

exports.handler = async (event) => {
  try {
    if (!TABLE) return json(500, { error: 'TABLE_NAME belum diset' });
    if (!API_KEY) return json(500, { error: 'API_KEY belum diset' });
    if (!isAuthorized(event)) return json(401, { error: 'kunci API salah atau tidak ada' });
    const { key, id } = route(event);
    let body;
    try { body = parseBody(event); }
    catch { return json(400, { error: 'body bukan JSON valid' }); }

    if (id !== undefined && !UUID_RE.test(id)) return json(404, { error: 'tiket tidak ditemukan' });

    switch (key) {
      case 'POST /api/tickets': {
        const { buyer_name, type = 'regular', price } = body;
        const error = validateTicket({ buyer_name, type, price });
        if (error) return json(400, { error });
        const item = {
          id: randomUUID(),
          buyer_name: buyer_name.trim(),
          type,
          price,
          created_at: new Date().toISOString(),
        };
        await db.send(new PutCommand({
          TableName: TABLE, Item: item,
          ConditionExpression: 'attribute_not_exists(id)',
        }));
        return json(201, item);
      }

      case 'GET /api/tickets':
        return json(200, await listTickets());

      case 'PUT /api/tickets/{id}': {
        const { buyer_name, type, price } = body;
        const error = validateTicket({ buyer_name, type, price });
        if (error) return json(400, { error });
        // Pakai alias #n/#t/#p karena "type" adalah kata cadangan DynamoDB.
        const r = await db.send(new UpdateCommand({
          TableName: TABLE, Key: { id },
          UpdateExpression: 'SET #n = :n, #t = :t, #p = :p',
          ConditionExpression: 'attribute_exists(id)',
          ExpressionAttributeNames: { '#n': 'buyer_name', '#t': 'type', '#p': 'price' },
          ExpressionAttributeValues: { ':n': buyer_name.trim(), ':t': type, ':p': price },
          ReturnValues: 'ALL_NEW',
        }));
        return json(200, r.Attributes);
      }

      case 'DELETE /api/tickets/{id}':
        // Pakai kondisi agar delete gagal (404) kalau id tidak ada.
        await db.send(new DeleteCommand({
          TableName: TABLE, Key: { id }, ConditionExpression: 'attribute_exists(id)',
        }));
        return json(204);

      default:
        return json(404, { error: 'route tidak ditemukan' });
    }
  } catch (e) {
    // Gagal kondisi attribute_exists berarti tiket tidak ada.
    if (e.name === 'ConditionalCheckFailedException') return json(404, { error: 'tiket tidak ditemukan' });
    console.error(e);
    return json(500, { error: 'internal error' });
  }
};
