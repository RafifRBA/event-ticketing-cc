#!/usr/bin/env bash
# Uji keamanan API tiket tanpa mengubah data. Contoh: ./scripts/test-security.sh <URL>
# Jika pakai API key: API_KEY="$(cat .api-key)" ./scripts/test-security.sh <URL>
set -u

BASE="${1:?Usage: $0 <base-url>}"
BASE="${BASE%/}"
REGION="${REGION:-ap-southeast-2}"
ORIGIN_OK='http://localhost:8000'
ORIGIN_LAIN='https://contoh-asing.example'
H='Content-Type: application/json'
FAKE_ID='00000000-0000-0000-0000-000000000000'
PASS=0; FAIL=0
AUTH=()
[ -n "${API_KEY:-}" ] && AUTH=(-H "x-api-key: $API_KEY")

hasil() {
  if [ "$1" -eq 0 ]; then echo "   -> PASS $2"; PASS=$((PASS+1))
  else echo "   -> FAIL $2"; FAIL=$((FAIL+1)); fi
}
cek() {
  local title="$1" expected="$2"; shift 2
  local out code body
  echo "== $title (harap $expected)"
  out=$(curl -s -m 20 -w $'\n%{http_code}' "${AUTH[@]}" "$@")
  code="${out##*$'\n'}"; body="${out%$'\n'*}"
  echo "$body [$code]"
  [ "$code" = "$expected" ]; hasil $? ""
}
jumlah() { curl -s -m 20 "${AUTH[@]}" "$BASE/api/tickets" | jq 'length'; }

echo "Base URL: $BASE"
echo "Waktu   : $(date -u +%Y-%m-%dT%H:%M:%SZ)"
AWAL=$(jumlah)
echo "Jumlah tiket sebelum tes: $AWAL"

echo
echo "## 1. Validasi input"
cek "Body bukan JSON" 400 -X POST "$BASE/api/tickets" -H "$H" -d '{rusak'
cek "Harga negatif" 400 -X POST "$BASE/api/tickets" -H "$H" -d '{"buyer_name":"X","price":-1}'
cek "Harga berupa teks" 400 -X POST "$BASE/api/tickets" -H "$H" -d '{"buyer_name":"X","price":"1000"}'
cek "Nama hanya spasi" 400 -X POST "$BASE/api/tickets" -H "$H" -d '{"buyer_name":"   ","price":1}'
cek "Path traversal di id" 404 -X DELETE "$BASE/api/tickets/..%2F..%2Fetc"
cek "id bukan UUID (ditolak kode Lambda)" 404 -X DELETE "$BASE/api/tickets/bukan-uuid"
cek "id UUID yang tidak ada" 404 -X DELETE "$BASE/api/tickets/$FAKE_ID"
cek "Method yang tidak didaftarkan" 404 -X PATCH "$BASE/api/tickets"

echo
echo "## 2. CORS"
preflight() {
  curl -s -m 20 -D - -o /dev/null -X OPTIONS "$BASE/api/tickets" \
    -H "Origin: $1" -H 'Access-Control-Request-Method: DELETE' | tr -d '\r' |
    grep -i '^access-control-allow-origin' || true
}
echo "== Preflight dari $ORIGIN_OK (harap diizinkan)"
r=$(preflight "$ORIGIN_OK"); echo "${r:-tanpa header access-control-allow-origin}"
[ -n "$r" ]; hasil $? ""
echo "== Preflight dari $ORIGIN_LAIN (harap tidak diizinkan)"
r=$(preflight "$ORIGIN_LAIN"); echo "${r:-tanpa header access-control-allow-origin}"
[ -z "$r" ]; hasil $? ""

echo
echo "## 3. Jalur akses"
echo "== HTTP tanpa TLS (harap tidak terhubung)"
code=$(curl -s -m 8 -o /dev/null -w '%{http_code}' "http://${BASE#https://}/api/tickets")
echo "[$code]"
[ "$code" = "000" ]; hasil $? ""
echo "== Scan DynamoDB langsung tanpa kredensial (harap ditolak)"
out=$(curl -s -m 20 -w $'\n%{http_code}' "https://dynamodb.$REGION.amazonaws.com/" \
  -H 'X-Amz-Target: DynamoDB_20120810.Scan' -H 'Content-Type: application/x-amz-json-1.0' \
  -d '{"TableName":"tickets"}')
code="${out##*$'\n'}"; body="${out%$'\n'*}"
echo "$body [$code]"
[[ "$code" = 400 && "$body" == *MissingAuthenticationToken* ]]; hasil $? ""

echo
echo "## 4. Throttling (rate 5, burst 10)"
echo "== 60 GET bersamaan, jumlah respons per status"
ringkas=$(seq 60 | xargs -P 30 -I{} curl -s -m 30 -o /dev/null -w '%{http_code}\n' "${AUTH[@]}" "$BASE/api/tickets" | sort | uniq -c)
echo "$ringkas"
grep -qE ' 429$' <<<"$ringkas"; hasil $? "(harap ada 429)"

echo
read -t 5 <> <(:) # tunggu 5 detik agar kuota throttling pulih
AKHIR=$(jumlah)
echo "Jumlah tiket sesudah tes: $AKHIR"
echo "== Data tidak berubah"
[ "$AWAL" = "$AKHIR" ]; hasil $? ""

echo
echo "## 5. Autentikasi"
if [ -n "${API_KEY:-}" ]; then
  read -t 3 <> <(:)
  simpan=("${AUTH[@]}"); AUTH=()
  cek "GET tanpa kunci" 401 "$BASE/api/tickets"
  cek "GET dengan kunci salah" 401 -H 'x-api-key: kunci-salah' "$BASE/api/tickets"
  cek "DELETE tanpa kunci" 401 -X DELETE "$BASE/api/tickets/$FAKE_ID"
  AUTH=("${simpan[@]}")
  echo "== GET dengan kunci benar (harap 200)"
  code=$(curl -s -m 20 -o /dev/null -w '%{http_code}' "${AUTH[@]}" "$BASE/api/tickets"); echo "[$code]"
  [ "$code" = 200 ]; hasil $? ""
else
  echo "== GET tanpa kredensial apa pun"
  echo "[$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$BASE/api/tickets")] API_KEY tidak diberikan, autentikasi tidak diuji."
fi

echo
echo "Hasil: $PASS PASS, $FAIL FAIL"
[ "$FAIL" -eq 0 ]
