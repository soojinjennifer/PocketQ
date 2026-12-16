# 참고자료: AI Hub 수학 교과 문제 풀이과정 데이터 (dataSetSn=71859)

이 문서는 `source.json`(코드가 읽는 구조화 매니페스트)과 동일한 내용을 사람이 읽기 쉬운
산문으로 정리한 것이다. 두 파일의 내용이 어긋나면 `source.json`을 기준으로 한다.

## 출처

- URL: https://www.aihub.or.kr/aihubdata/data/view.do?dataSetSn=71859 (**확인 필요** — 오너가 실제 내려받은 데이터셋 페이지와 일치하는지 미검증)
- 수집일: 알 수 없음(`retrievedAt: "UNKNOWN"`). `reference_sources.retrieved_at`은 timestamptz NOT NULL이므로 DB 임포트 전에 실제 시각으로 바꿔야 한다.
- 발행자: 한국지능정보사회진흥원(NIA) AI Hub
- 자료 유형: 공공 데이터셋(`public_dataset`)

## 교육과정 범위

- 교육과정 버전: 2015 개정(라벨의 기본 성취기준). 2022 개정 성취기준도 함께 들어 있다.
- 과목: 수학 전반(`MATH`) — 초·중·고 학년별 문항이 섞여 있다.

## 라이선스 상태

- 라이선스/이용약관: **미검증** (`licenseVerified: false`)
- 현재 허용 용도: `usageMode: REFERENCE_ONLY` — 유사 문제 DB 트랙(SP) 내부 검색 설정 검증용 참고 자료.

## 데이터 보관 원칙

- 원본 라벨 JSON과 정규화 산출물(JSONL/리포트)은 오너 로컬 머신에만 둔다(`ProblemDB/`, `data/aihub/`는 `.gitignore` 대상).
- 저장소 테스트는 구조만 흉내 낸 합성 fixture(`apps/api/src/infrastructure/similarProblem/__fixtures__/aihub-synthetic/`)만 사용한다.

## 금지된 용도 (오너 결정 전까지 전부 금지)

- AI Hub 원본 데이터나 문항 텍스트를 저장소에 커밋하는 것
- AI Hub 문항 텍스트를 학생(서비스 사용자)에게 노출하는 것
- AI Hub 문항 텍스트를 외부 AI API(OpenAI 등)로 전송하는 것 — 허용 여부 미결정
- 이 자료를 AI 모델 파인튜닝 데이터로 사용하는 것
- 임베딩 생성 — SP-3 착수 시점에 오너가 결정하기 전까지 금지

## 정규화 파이프라인

```
corepack pnpm -F api similar:normalize -- --input <라벨 JSON 디렉터리> --out <출력.jsonl> [--report <리포트.json>] [--limit N] [--recursive]
```

입력 디렉터리는 반드시 명시해야 하며(기본값 없음), 저장소 루트나 그 상위 디렉터리는 거부한다.
