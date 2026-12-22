-- 수풀잉 오답노트(PRD §4.10 MYPAGE-7~8, §7 diagnoses): "봐 주세요" 진단 결과 저장 테이블
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다.
-- (이 저장소에는 supabase CLI가 없으므로 파일만 관리하고 실행은 오너가 직접 한다.)
-- 2026-12-23 PocketQ 운영 DB에 적용했다(오너 승인).
--
-- 비파괴 변경이다 — 새 테이블 1개와 select 정책 1개만 만든다. 기존 problems/solutions/chat_messages/resume_solutions는 건드리지 않는다.
-- 재실행 안전하다(`create table if not exists`, 정책은 `drop policy if exists` 후 다시 만든다).
-- 단, 이 파일의 이전 버전을 이미 적용한 DB에 다시 실행하면 나중에 추가된 컬럼·제약은 생기지 않는다(별도 `alter table` 필요).
--
-- 서버는 `DIAGNOSIS_PERSIST_ENABLED=true`이고 첫 사용 시 이 테이블을 탐지한 경우에만 읽고 쓴다. 진단이 성공하면 문제당 1행
-- (problem_id unique) upsert로 저장한다 — 다시 진단하면 최신 결과로 교체된다. 쓰기는 service role(서버)만 하므로 쓰기 정책은
-- 만들지 않는다. problems 삭제 시 on delete cascade로 함께 삭제된다(서버의 deleteProblems 코드는 바뀌지 않는다).
-- 적용 뒤에는 API 서버 재시작을 권장한다(탐지 결과 "사용 불가"는 5분 뒤 재탐지). 켜는 순서는 docs/DEPLOYMENT.md "오답노트 적용".

create table if not exists diagnoses (
  id uuid primary key default gen_random_uuid(),
  problem_id uuid not null unique references problems(id) on delete cascade,
  -- 진단에 실제로 쓴 학생 풀이 줄 [{lineNo, latex}]. 줄별 판정은 저장하지 않고 화면이 아래 두 값으로 계산한다.
  -- 실질 상한은 서버가 검사한다(`savedDiagnosisSchema`: 1~50줄·줄당 500자·lines JSON UTF-8 32,768B). DB 제약은 resume_solutions와
  -- 같이 그보다 느슨한 안전망이다(jsonb 이진 크기 65,536B).
  work_lines jsonb not null,
  last_valid_line smallint not null,
  stall_line smallint,
  error_type_label text,
  error_detail text,
  related_concepts jsonb not null default '[]'::jsonb,
  reached_answer_with_notes boolean not null,
  is_low_confidence boolean not null,
  ai_provider text not null,
  ai_model text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint diagnoses_work_lines_shape check (
    jsonb_typeof(work_lines) = 'array'
      and jsonb_array_length(work_lines) between 1 and 50
      and pg_column_size(work_lines) <= 65536),
  constraint diagnoses_related_concepts_is_array check (jsonb_typeof(related_concepts) = 'array'),
  constraint diagnoses_line_range check (last_valid_line >= 0 and (stall_line is null or stall_line >= 1))
);

alter table diagnoses enable row level security;

drop policy if exists "diagnoses_select_own" on diagnoses;
create policy "diagnoses_select_own" on diagnoses
  for select using (exists (select 1 from problems p where p.id = diagnoses.problem_id and p.user_id = auth.uid()));

-- PostgREST 스키마 캐시를 갱신한다(갱신 전에는 이 테이블을 조회하면 PGRST205로 거부된다).
notify pgrst, 'reload schema';

-- 롤백(오너 판단, 저장된 진단이 함께 사라진다 — 실행 전 백업 필요):
-- 서버의 DIAGNOSIS_PERSIST_ENABLED를 먼저 끈 뒤 실행한다.
-- drop table if exists diagnoses;
-- notify pgrst, 'reload schema';
