#!/usr/bin/env bash
# 결제 3A 테스트 전용 PKI 생성 스크립트(계획 .omc/plans/billing_phase3a.md §3.4). **운영에 절대 쓰지 않는다.**
# Apple JWS 체인(루트 → 중간(OID 1.2.840.113635.100.6.2.1) → 리프(OID 1.2.840.113635.100.6.11.1), EC P-256)을 흉내 낸다.
# 결과물(pki/, pki-rogue/)을 저장소에 커밋한다. 키도 테스트 전용이라 커밋한다(실제 Apple 키·.p8과 무관).
# 유효 기간: 생성 시점부터 20년(7300일). 테스트 fixture의 signedDate는 이 기간 안이어야 한다(라이브러리는 온라인 검사를 끄면
# payload signedDate로 인증서 유효 기간을 본다). 다시 만들면 생성일이 바뀌므로 fixture 날짜(2027년)가 그 뒤인지 확인한다.
# 사용: bash apps/api/src/test-support/apple/generateTestPki.sh   (macOS LibreSSL 3.3 / OpenSSL 1.1+ 확인)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DAYS=7300
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

cat > "$WORK/openssl.cnf" <<'CNF'
[ req ]
distinguished_name = dn
[ dn ]
[ root ]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
[ inter ]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
1.2.840.113635.100.6.2.1 = ASN1:NULL
[ inter_noid ]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
[ leaf ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
authorityKeyIdentifier = keyid
1.2.840.113635.100.6.11.1 = ASN1:NULL
[ leaf_noid ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
authorityKeyIdentifier = keyid
CNF

key() { # $1 = 출력 경로(PKCS#8 PEM)
  openssl ecparam -name prime256v1 -genkey -noout -out "$WORK/k.pem"
  openssl pkcs8 -topk8 -nocrypt -in "$WORK/k.pem" -out "$1"
}

serial() { echo "0x$(openssl rand -hex 8)"; }

root() { # $1 = 디렉터리, $2 = CN
  key "$1/root.key.pem"
  openssl req -x509 -new -batch -key "$1/root.key.pem" -subj "/CN=$2/O=PocketQ TEST ONLY" -days "$DAYS" -sha256 \
    -config "$WORK/openssl.cnf" -extensions root -set_serial "$(serial)" -out "$1/root.cert.pem"
}

issue() { # $1 = 디렉터리, $2 = 이름, $3 = 발급자 이름, $4 = 확장 섹션, $5 = CN
  key "$1/$2.key.pem"
  openssl req -new -batch -key "$1/$2.key.pem" -subj "/CN=$5/O=PocketQ TEST ONLY" -config "$WORK/openssl.cnf" -out "$WORK/$2.csr"
  openssl x509 -req -in "$WORK/$2.csr" -CA "$1/$3.cert.pem" -CAkey "$1/$3.key.pem" -set_serial "$(serial)" -days "$DAYS" -sha256 \
    -extfile "$WORK/openssl.cnf" -extensions "$4" -out "$1/$2.cert.pem" 2>/dev/null
}

for dir in pki pki-rogue; do
  rm -rf "${HERE:?}/$dir"
  mkdir -p "$HERE/$dir"
done

# 정상 세트 + 실패 케이스(중간 OID 없음, 리프 OID 없음)
root "$HERE/pki" "PocketQ TEST Apple Root CA"
issue "$HERE/pki" intermediate root inter "PocketQ TEST Apple WWDR Intermediate"
issue "$HERE/pki" leaf intermediate leaf "PocketQ TEST Apple StoreKit Signing"
issue "$HERE/pki" leaf-noid intermediate leaf_noid "PocketQ TEST Leaf Without OID"
issue "$HERE/pki" intermediate-noid root inter_noid "PocketQ TEST Intermediate Without OID"
issue "$HERE/pki" leaf-under-noid intermediate-noid leaf "PocketQ TEST Leaf Under Intermediate Without OID"

# 다른 루트로 만든 세트(위조 체인)
root "$HERE/pki-rogue" "PocketQ TEST Rogue Root CA"
issue "$HERE/pki-rogue" intermediate root inter "PocketQ TEST Rogue Intermediate"
issue "$HERE/pki-rogue" leaf intermediate leaf "PocketQ TEST Rogue Leaf"

echo "generated test PKI under $HERE/pki and $HERE/pki-rogue (valid ${DAYS} days)"
