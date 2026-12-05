# event-ticketing-cc

Tugas Cloud Computing (Design & AWS Setup).

Rafif Raihan Bahrul Alam · 24/534432/TK/59237

Repository: https://github.com/RafifRBA/event-ticketing-cc

API CRUD sederhana untuk tiket acara (tipe `regular` atau `vip`), dibangun dengan arsitektur
**Track C: Serverless** di AWS Academy Cloud Foundations Sandbox, region `us-east-1`, lalu dilanjutkan di akun
AWS Free Plan, region `ap-southeast-2`.

## Dua tahap pengerjaan

Proyek ini awalnya dikerjakan di Sandbox, dan di sana muncul kendala. DynamoDB dan API Gateway ditolak untuk role
lab, sehingga rancangan Track C diganti sementara dengan Lambda Function URL dan Amazon S3. Karena masih ada sisa
credit di akun AWS Free Plan, tahap kedua dikerjakan di akun itu dan rancangan awalnya bisa dipasang utuh, yaitu
API Gateway, Lambda, dan DynamoDB. Kedua versi kode disimpan di repo.

| | Tahap 1 | Tahap 2 |
|---|---|---|
| Lingkungan | AWS Academy Sandbox, `us-east-1` | AWS Free Plan, `ap-southeast-2` |
| Endpoint HTTPS | Lambda Function URL | API Gateway (HTTP API) |
| Compute | Lambda, Node.js 26.x | Lambda, Node.js 24.x |
| Penyimpanan | Amazon S3 | Amazon DynamoDB |
| IAM | `LabRole` bawaan lab | role sendiri dengan izin terbatas |
| Autentikasi | belum ada | kunci API di header `x-api-key` |
| Kode | [lambda/index.js](lambda/index.js) | [lambda/index-dynamodb.js](lambda/index-dynamodb.js) |

## Tahap 1. Sandbox

![Diagram arsitektur tahap 1](docs/architecture.png)

### Arsitektur

```
Client (curl/Postman) --HTTPS--> Lambda Function URL --> AWS Lambda ticketing-api --> Amazon S3 (private)
                                                              |                         tickets/<id>.json
                                                              +-- IAM LabRole (execution role)
                                                              +-- CloudWatch Logs
```

| Komponen | Peran |
|---|---|
| Lambda Function URL | Endpoint HTTPS publik (auth type `NONE`, invoke mode `BUFFERED`) |
| AWS Lambda `ticketing-api` | Node.js 26.x. Routing, validasi, dan logika CRUD dalam satu fungsi |
| Amazon S3 `event-ticketing-534432` | Penyimpanan: satu objek JSON per tiket, key `tickets/<id>.json`. Block Public Access aktif, enkripsi SSE-S3 |
| IAM `LabRole` | Execution role Lambda. Memberi izin ke S3 dan CloudWatch Logs, jadi tidak ada access key di kode |
| CloudWatch Logs | Log eksekusi Lambda (`/aws/lambda/ticketing-api`) |

### Kenapa bukan API Gateway + Lambda + DynamoDB?

Contoh Track C di briefing tidak bisa dipakai utuh di lingkungan lab:

- Role lab `voclabs` tidak diizinkan `dynamodb:CreateTable`, baik di Sandbox maupun di environment
  Lab Project (bukti: `evidence/00a-dynamodb-denied.png`).
- Role lab juga ditolak membuat API di API Gateway (`apigateway:PUT`) di Sandbox
  (bukti: `evidence/00b-apigateway-denied.png`).
- Environment Lab Project tidak mengizinkan pembuatan fungsi Lambda.

Karena DynamoDB tidak bisa dipakai di Sandbox, penyimpanannya diganti dengan **Amazon S3**. Karena API Gateway
juga ditolak, endpoint HTTPS-nya memakai **Lambda Function URL**, dan keempat route diarahkan di dalam fungsi.

## Tahap 2. AWS Free Plan

![Diagram arsitektur tahap 2](docs/architecture-free-plan.png)

```
Client (frontend/curl) --HTTPS--> API Gateway HTTP API --> AWS Lambda ticketing-api --> Amazon DynamoDB
                                                                |                         tabel tickets
                                                                +-- IAM role
                                                                +-- CloudWatch Logs
```

| Komponen | Peran |
|---|---|
| API Gateway `ticketing-http-api` | Empat route CRUD, stage `$default`, CORS, throttling 5 request per detik dengan burst 10 |
| AWS Lambda `ticketing-api` | Node.js 24.x, memory 128 MB, timeout 10 detik, env `TABLE_NAME` dan `API_KEY` |
| Amazon DynamoDB `tickets` | Satu item per tiket, partition key `id` (String), kapasitas 5 read dan 5 write |
| IAM role Lambda | Policy sendiri berisi `PutItem`, `Scan`, `UpdateItem`, `DeleteItem` khusus tabel `tickets` dan izin log |
| CloudWatch Logs | Log eksekusi Lambda |

Akun yang dipakai hanya mengizinkan Lambda, DynamoDB, dan API Gateway di region `ap-southeast-2`, jadi semua
resource tahap 2 dibuat di sana. Role Lambda juga masih membawa policy bawaan `AWSLambdaBasicExecutionRole`, yang
isinya izin CloudWatch Logs.

### Autentikasi

Setiap request ke API tahap 2 harus membawa header `x-api-key`. HTTP API tidak punya fitur API key bawaan, jadi
pemeriksaannya dilakukan di fungsi Lambda. Nilainya dibandingkan dengan env `API_KEY` memakai `timingSafeEqual`.
Request tanpa kunci atau dengan kunci salah dijawab `401` sebelum menyentuh tabel, dan kalau `API_KEY` belum diset
fungsi menolak semua request dengan `500`. Kuncinya tidak disimpan di repo.

Ini satu kunci bersama untuk panitia, bukan akun per pengguna. Langkah berikutnya kalau butuh login per orang adalah
Amazon Cognito.

## Entitas: `Ticket`

| Atribut | Tipe | Aturan |
|---|---|---|
| `id` | string (UUID v4) | dibuat aplikasi (`crypto.randomUUID()`) |
| `buyer_name` | string | wajib, tidak boleh kosong atau hanya spasi, disimpan setelah di-trim |
| `type` | string | `regular` atau `vip`, default `regular` saat create |
| `price` | integer | bilangan bulat >= 0 |
| `created_at` | string (ISO 8601) | diisi aplikasi saat create, tidak berubah saat update |

## Endpoint

Endpoint, body, dan kode status sama di kedua tahap. Bedanya ada di base URL, dan tahap 2 juga mewajibkan header
`x-api-key` (tanpa itu jawabannya `401`).

| Tahap | Base URL |
|---|---|
| 1 | `https://<id>.lambda-url.us-east-1.on.aws` |
| 2 | `https://<api-id>.execute-api.ap-southeast-2.amazonaws.com` |

| Aksi | Method dan path | Body | Respons |
|---|---|---|---|
| Create | `POST /api/tickets` | `buyer_name`, `type` (opsional), `price` | `201` + tiket, atau `400` kalau tidak valid |
| Read (list) | `GET /api/tickets` | - | `200` + array tiket, terbaru di atas |
| Update | `PUT /api/tickets/{id}` | `buyer_name`, `type`, `price` | `200` + tiket baru, `400` kalau tidak valid, atau `404` kalau id tidak ada |
| Delete | `DELETE /api/tickets/{id}` | - | `204`, atau `404` kalau id tidak ada |

Contoh:

```bash
URL=https://<api-id>.execute-api.ap-southeast-2.amazonaws.com
API_KEY="$(cat .api-key)"
curl -X POST $URL/api/tickets -H "x-api-key: $API_KEY" -H 'Content-Type: application/json' \
  -d '{"buyer_name":"Budi","type":"vip","price":250000}'
curl -H "x-api-key: $API_KEY" $URL/api/tickets
```

## Struktur repo

```
lambda/index.js                  kode Lambda tahap 1 (S3)
lambda/index-dynamodb.js         kode Lambda tahap 2 (DynamoDB)
lambda/package.json              dependensi AWS SDK v3
infra/iam-policy-dynamodb.json   policy IAM tahap 2 (placeholder nomor akun)
frontend/                        halaman panitia (HTML, CSS, JavaScript)
scripts/test-crud.sh             tes 8 skenario CRUD lewat internet
scripts/test-security.sh         uji keamanan API
docs/architecture.png            diagram arsitektur tahap 1
docs/architecture-free-plan.png  diagram arsitektur tahap 2
docs/design-brief.pdf            design brief (2 halaman, tahap 1)
docs/deployment-plan.pdf         langkah deploy yang bisa diulang (tahap 1)
docs/penunjang-free-plan.pdf     dokumen penunjang tahap 2
evidence/                        screenshot dan output tes AWS
```

## Deploy dan tes

Langkah lengkap tahap 1 ada di [docs/deployment-plan.pdf](docs/deployment-plan.pdf), sedangkan tahap 2 ada di
[docs/penunjang-free-plan.pdf](docs/penunjang-free-plan.pdf).

### Tahap 1

1. Buat bucket S3 privat.
2. Buat Lambda `ticketing-api` (Node.js 26.x, role `LabRole`, Function URL auth `NONE`).
3. Tempel `lambda/index.js` sebagai `index.js`, set env `BUCKET_NAME`, timeout 10 detik.
4. Jalankan tes:

```bash
./scripts/test-crud.sh https://<id>.lambda-url.us-east-1.on.aws | tee evidence/06-curl-crud.txt
```

### Tahap 2

1. Buat tabel DynamoDB `tickets` dengan partition key `id` bertipe String.
2. Buat Lambda `ticketing-api` (Node.js 24.x) dengan role baru.
3. Tempel isi `lambda/index-dynamodb.js` sebagai `index.js`, set env `TABLE_NAME`, timeout 10 detik.
4. Buat kunci API dengan `openssl rand -hex 24 > .api-key` (file ini diabaikan Git), lalu salin isinya ke env
   `API_KEY` di Lambda.
5. Tambahkan policy ke role untuk empat aksi DynamoDB di tabel `tickets`.
6. Buat HTTP API dengan empat route ke fungsi tersebut, lalu atur CORS dan throttling.
7. Jalankan tes:

```bash
API_KEY="$(cat .api-key)" ./scripts/test-crud.sh https://<api-id>.execute-api.ap-southeast-2.amazonaws.com \
  | tee evidence/23-curl-crud-auth.txt
```

### Dependensi

Kode Lambda hanya memakai AWS SDK v3 yang sudah tersedia di runtime, jadi tidak ada paket yang perlu diunggah.
Daftarnya ada di [lambda/package.json](lambda/package.json). Skrip tes butuh `curl` dan `jq`, sedangkan frontend
cukup dijalankan dengan Python. Policy IAM tahap 2 ada di
[infra/iam-policy-dynamodb.json](infra/iam-policy-dynamodb.json).

## Pembersihan resource

Tahap 2, di region `ap-southeast-2`:

1. API Gateway: hapus `ticketing-http-api`.
2. Lambda: hapus fungsi `ticketing-api`.
3. IAM: hapus role fungsi dan policy-nya.
4. CloudWatch: hapus log group `/aws/lambda/ticketing-api`.
5. DynamoDB: hapus tabel `tickets`.

Tahap 1, di Sandbox:

1. Hapus fungsi `ticketing-api`, yang sekaligus menghapus Function URL.
2. Kosongkan bucket `event-ticketing-534432`, lalu hapus bucketnya.
3. Hapus log group `/aws/lambda/ticketing-api`.

## Frontend

Halaman panitia di `frontend/` dipakai untuk melihat, menambah, mengubah, dan menghapus tiket. Halaman ini dibuat
dengan HTML, CSS, dan JavaScript biasa tanpa build step. Salin
`frontend/config.example.js` menjadi `frontend/config.js`, lalu isi alamat API di sana. File `config.js` tidak ikut
masuk repo supaya URL API tidak tersebar. Saat API menjawab `401`, halaman meminta kunci panitia. Kunci disimpan di
`sessionStorage`, jadi hilang saat tab ditutup atau tombol "Kunci loket" ditekan.

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory frontend
```

Lalu buka `http://localhost:8000`. API harus mengizinkan CORS untuk alamat itu. Di tahap 2 pengaturannya ada di
API Gateway > `ticketing-http-api` > CORS, sedangkan untuk Function URL tahap 1 ada di Lambda > `ticketing-api` >
Configuration > Function URL > Edit > Configure CORS.

| Pengaturan | Nilai |
|---|---|
| Allow origin | `http://localhost:8000` |
| Allow methods | `GET`, `POST`, `PUT`, `DELETE` |
| Allow headers | `content-type`, dan `x-api-key` untuk tahap 2 |

Demo tambah, muat ulang, ubah, dan hapus tiket lewat halaman panitia (API tahap 2), diakhiri dengan mengunci loket
sehingga halaman meminta kunci panitia lagi:

![Demo CRUD lewat frontend](evidence/16-demo-crud.gif)

![Halaman panitia](evidence/09-frontend-live.png)

Font Barlow di `frontend/fonts/` berlisensi OFL.

## Tes persistensi dan pemulihan (tahap 2)

**Data tetap ada setelah restart.** Konfigurasi fungsi diubah sehingga Lambda memakai instance baru, terlihat dari
`INIT_START` di log. Ketiga tiket yang dibaca sesudahnya identik dengan sebelumnya, karena data disimpan di
DynamoDB dan bukan di fungsi. Hasilnya ada di
[evidence/17-persistence-restart.txt](evidence/17-persistence-restart.txt).

**Gagal lalu pulih.** Policy tabel dilepas dari role Lambda. `GET` dan `POST` menjawab `500`, dan CloudWatch mencatat
`AccessDeniedException` untuk `dynamodb:Scan` dan `dynamodb:PutItem`. Setelah policy dipasang kembali, API menjawab
`200` dan datanya tidak berubah. Hasilnya ada di
[evidence/19-failure-recovery.txt](evidence/19-failure-recovery.txt).

## Uji keamanan (tahap 2)

Skrip [scripts/test-security.sh](scripts/test-security.sh) menguji validasi input, CORS, akses tanpa TLS, akses
langsung ke DynamoDB tanpa kredensial, throttling, dan autentikasi, tanpa mengubah data.

| Waktu uji | Hasil | Bukti |
|---|---|---|
| Sebelum autentikasi | 14 PASS, 0 FAIL, dan terlihat bahwa API bisa dipanggil siapa saja | [22-security-test.txt](evidence/22-security-test.txt) |
| Sesudah autentikasi | 18 PASS, 0 FAIL, termasuk `401` tanpa kunci dan dengan kunci salah | [24-security-test-auth.txt](evidence/24-security-test-auth.txt) |

Tes CRUD juga diulang dengan kunci dan hasilnya 8 PASS, 0 FAIL
([23-curl-crud-auth.txt](evidence/23-curl-crud-auth.txt)). Saat 60 request dikirim bersamaan, sebagian ditolak dengan
`429` oleh throttling API Gateway dan sebagian dengan `503` karena akun dibatasi 10 eksekusi Lambda bersamaan.

```bash
API_KEY="$(cat .api-key)" ./scripts/test-security.sh https://<api-id>.execute-api.ap-southeast-2.amazonaws.com
```

## Status

- [x] Bucket S3, Lambda, dan Function URL sudah dibuat di `us-east-1`
- [x] Function test di console Lambda: POST 201, objek muncul di S3
- [x] Tes konektivitas lewat internet: **8 PASS, 0 FAIL** (`evidence/06-curl-crud.txt`)
- [x] Tahap 2: tabel DynamoDB, Lambda, dan HTTP API aktif di `ap-southeast-2`
- [x] Tahap 2: tes lewat internet **8 PASS, 0 FAIL** (`evidence/08-curl-crud-apigateway.txt`)
- [x] Frontend membaca dan menulis data lewat API tahap 2
- [x] Data tetap ada setelah restart
- [x] Skenario gagal dan pulih
- [x] Autentikasi API tahap 2 dengan header `x-api-key`
- [x] Uji keamanan: **18 PASS, 0 FAIL** (`evidence/24-security-test-auth.txt`)

## Bukti AWS

### Tahap 1

| File | Isi |
|---|---|
| `evidence/00a-dynamodb-denied.png` | `dynamodb:CreateTable` ditolak untuk role lab |
| `evidence/00b-apigateway-denied.png` | `apigateway:PUT` (membuat API) ditolak untuk role lab |
| `evidence/01-s3-bucket.png` | bucket privat, Block all public access aktif |
| `evidence/02-lambda-config.png` | execution role `LabRole` dan resource policy Function URL |
| `evidence/03-lambda-test.png` | test event POST di console, status 201 |
| `evidence/04-s3-objects.png` | objek `tickets/<id>.json` tertulis oleh Lambda |
| `evidence/05-function-url.png` | Function URL, auth type `NONE` |
| `evidence/06-curl-crud.txt` | output tes CRUD lewat internet |
| `evidence/07-cloudwatch-log.png` | log eksekusi di CloudWatch |

### Tahap 2

| File | Isi |
|---|---|
| `evidence/08-curl-crud-apigateway.txt` | output tes CRUD lewat API Gateway |
| `evidence/09-frontend-live.png` | halaman panitia menampilkan data dari API |
| `evidence/10-dynamodb-table.png` | item di tabel `tickets` |
| `evidence/11-lambda-test.png` | test event POST di console, status 201 |
| `evidence/12-iam-policy.png` | policy dengan izin terbatas |
| `evidence/13-apigateway-routes.png` | empat route HTTP API |
| `evidence/14-apigateway-cors.png` | pengaturan CORS |
| `evidence/15-cloudwatch-log.png` | log eksekusi di CloudWatch |
| `evidence/16-demo-crud.gif` | rekaman CRUD lewat halaman panitia |
| `evidence/17-persistence-restart.txt` | data sebelum dan sesudah restart |
| `evidence/18-restart-log.png` | log instance Lambda baru |
| `evidence/19-failure-recovery.txt` | respons saat gagal dan sesudah pulih |
| `evidence/20-failure-log.png` | `AccessDeniedException` di CloudWatch |
| `evidence/21-recovery-policy.png` | policy terpasang kembali |
| `evidence/22-security-test.txt` | uji keamanan sebelum autentikasi |
| `evidence/23-curl-crud-auth.txt` | tes CRUD dengan kunci API |
| `evidence/24-security-test-auth.txt` | uji keamanan sesudah autentikasi |

Nomor akun, alamat email, dan ID endpoint di bukti kedua tahap sudah disamarkan.

## Batasan yang diketahui

- Tahap 1 belum punya autentikasi, jadi siapa pun yang tahu Function URL bisa memanggil API.
- Tahap 2 memakai satu kunci bersama, sehingga pemanggil tidak bisa dibedakan dan kunci harus diganti untuk semua orang kalau bocor.
- CORS hanya membatasi browser dan tidak menghalangi permintaan langsung seperti `curl`.
- Tidak ada pemeriksaan versi data, sehingga kalau dua `PUT` ke tiket yang sama terjadi bersamaan, perubahan terakhir yang menang.
- Di tahap 2, `GET` memakai `Scan` yang membaca seluruh tabel.

Khusus tahap 1:

- Setelah sesi lab diakhiri, Function URL menjawab 403.
- `GET` membaca semua objek di `tickets/` satu per satu. Cukup untuk data kecil, lambat untuk ribuan tiket.
