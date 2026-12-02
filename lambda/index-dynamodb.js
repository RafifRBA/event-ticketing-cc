// Lambda handler untuk Event Ticketing (Track C: Serverless).
// Alur: API Gateway (HTTP API) -> Lambda -> Amazon DynamoDB.
// Penyimpanan: satu item per tiket di tabel DynamoDB, partition key = id.
// AWS SDK v3 sudah tersedia di runtime Node.js Lambda, tidak perlu npm install.
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient, PutCommand, ScanCommand, UpdateCommand, DeleteCommand,
} = require('@aws-sdk/lib-dynamodb');
const { randomUUID } = require('crypto');

// Kredensial diambil otomatis dari execution role, tidak ada access key di kode.
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE = process.env.TABLE_NAME;             // diisi di Configuration > Environment variables
const TYPES = ['regular', 'vip'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? '' : JSON.stringify(body),
});

function validateTicket({ buyer_name, type, price }) {
  if (typeof buyer_name !== 'string' || !buyer_name.trim()) return 'buyer_name wajib diisi';
  if (!TYPES.includes(type)) return `type harus salah satu dari: ${TYPES.join(', ')}`;
  if (!Number.isInteger(price) || price < 0) return 'price harus bilangan bulat >= 0';
  return null;
}

// Semua route masuk ke satu fungsi, jadi method + path dicocokkan di sini.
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
  return JSON.parse(raw); // error ditangkap pemanggil -> 400
}

// Scan membaca seluruh tabel (maks. 1 MB per halaman, jadi diulang sampai habis).
async function listTickets() {
  const items = [];
  let start;
  do {
    const r = await db.send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey: start }));
    items.push(...(r.Items || []));
    start = r.LastEvaluatedKey;
  } while (start);
  return items.sort((a, b) => b.created_at.localeCompare(a.created_at)); // terbaru di atas
}

exports.handler = async (event) => {
  try {
    if (!TABLE) return json(500, { error: 'TABLE_NAME belum diset' });
    const { key, id } = route(event);
    let body;
    try { body = parseBody(event); }
    catch { return json(400, { error: 'body bukan JSON valid' }); }

    // id harus UUID; selain itu pasti tidak ada.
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
          ConditionExpression: 'attribute_not_exists(id)', // jangan menimpa tiket lain
        }));
        return json(201, item);
      }

      case 'GET /api/tickets':
        return json(200, await listTickets());

      case 'PUT /api/tickets/{id}': {
        const { buyer_name, type, price } = body;
        const error = validateTicket({ buyer_name, type, price });
        if (error) return json(400, { error });
        // Satu operasi: ubah hanya kalau item ada. #n/#t/#p dipakai karena "type" kata terlarang.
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
        // Tanpa syarat, DeleteItem sukses walau id tidak ada, jadi dipasang kondisi.
        await db.send(new DeleteCommand({
          TableName: TABLE, Key: { id }, ConditionExpression: 'attribute_exists(id)',
        }));
        return json(204);

      default:
        return json(404, { error: 'route tidak ditemukan' });
    }
  } catch (e) {
    // Kondisi attribute_exists gagal = tiket tidak ada.
    if (e.name === 'ConditionalCheckFailedException') return json(404, { error: 'tiket tidak ditemukan' });
    console.error(e);
    return json(500, { error: 'internal error' });
  }
};
