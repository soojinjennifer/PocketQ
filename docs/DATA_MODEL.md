# 데이터 모델

전체 테이블 목록은 `docs/PRD_WHYMATH.md` §7, 정의는 `supabase/migrations/`가 기준이다. 이 문서에는 `diagnoses`만 정리했다.

## `diagnoses` — 진단 결과 (PRD MYPAGE-7·8)

SQL: `supabase/migrations/20270210000000_diagnoses.sql`. 2026-12-23 PocketQ 운영 DB에 적용했다(오너 승인).

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | uuid, PK | |
| `problem_id` | uuid, not null, unique | `problems.id`. 문제당 최신 1행. 문제를 삭제하면 함께 삭제 |
| `work_lines` | jsonb, not null | 진단에 실제로 쓴 풀이 줄 `[{lineNo, latex}]`, 1~50줄 |
| `last_valid_line` | smallint, not null | 0 이상 |
| `stall_line` | smallint | 1 이상, 막힌 줄이 없으면 null |
| `error_type_label` / `error_detail` | text | 오류 유형·설명, 없으면 null |
| `related_concepts` | jsonb, not null, 기본 `[]` | 문자열 배열 |
| `reached_answer_with_notes` / `is_low_confidence` | boolean, not null | |
| `ai_provider` / `ai_model` | text, not null | |
| `created_at` / `updated_at` | timestamptz, not null | 재진단하면 `updated_at`만 바뀐다 |

- RLS: 본인 문제의 행만 select. 쓰기 정책은 없고 서버(service role)만 쓴다.
- 서버는 저장 전과 상세 조회 때 `savedDiagnosisSchema`(`packages/validation`)로 검사한다. 줄별 판정은 저장하지 않고 화면이 계산한다.
- 저장·조회는 `DIAGNOSIS_PERSIST_ENABLED`로 켠다(기본 off). 켜는 순서는 `docs/DEPLOYMENT.md` "오답노트 적용".
