-- 동의 이력(consent_events)·법정 고지 메일 발송 기록(legal_notice_deliveries)
-- 기준: docs/legal/POLICY_2026-12.md §5(동의 증빙: 서버 전용, append-only, IP·User-Agent 미수집, 12/30부터 기록)·§6(보유 기준)·§9(12/22 개별 메일 NCP 자동 발송).
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 없음(auth.users만 참조). 파일 이름의 날짜 접두사는 적용 순서 번호일 뿐이다(20270126000000 뒤).
-- 적용 순서: API 배포와 무관.
--   - SQL 없이 새 API가 돌면: POST /api/consents·GET /api/consents/me는 503, 공지 메일 작업은 테이블이 없어 발송하지 않는다(already 0).
--   - SQL만 적용되면: 기존 동작과 같다.
--
-- 재실행 안전: create table/index if not exists, create or replace function, drop trigger if exists.
--
-- 설계:
--   - consent_events는 추가만 한다. UPDATE·DELETE·TRUNCATE를 트리거로 막는다(service_role·소유자도 막힌다).
--     service_role은 권한 수준에서도 select·insert만 갖는다(revoke all 뒤 다시 grant, 3절).
--     예외 1: 회원 탈퇴(auth.users 삭제) 때 FK `on delete set null`이 subject_user_id만 null로 바꾸는 UPDATE.
--     예외 2: 보관 기간이 지난 행을 지우는 `consent_events_purge_expired()`(security definer) 안의 DELETE.
--             "영원히 지울 수 없는" 설계를 쓰지 않는다 — 보유 기간이 끝난 기록은 이 함수로만 파기한다.
--   - IP·User-Agent 컬럼은 두지 않는다(POLICY §5·§6).
--   - RLS를 켜고 anon·authenticated에는 아무 권한도 주지 않는다. 쓰기는 API 서버(service_role)만 한다.
--   - 같은 제출의 재시도는 idempotency_key(고유)로 한 행만 남는다.

begin;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. consent_events
create table if not exists consent_events (
  event_id uuid primary key default gen_random_uuid(),
  -- 회원이면 회원 id. 탈퇴하면 null(행은 보관 등급에 따라 파기 함수가 지운다).
  subject_user_id uuid references auth.users(id) on delete set null,
  -- 가입 전 대상(예: 만 14세 미만 가입 보호자 동의 요청)의 임시 식별자. 회원 id와 둘 중 하나는 있어야 한다(삽입 시 검사).
  pending_subject_id text,
  actor_type text not null check (actor_type in ('self', 'guardian')),
  -- 보호자 동의일 때 보호자 기록 참조(원문 연락처·이름을 넣지 않는다).
  guardian_reference text,
  consent_type text not null check (consent_type in (
    'terms', 'privacy_collection', 'overseas_transfer', 'paid_subscription', 'guardian_payment', 'guardian_signup', 'price_increase'
  )),
  document_version text not null check (length(document_version) between 1 and 64),
  document_ref text,
  scope jsonb not null default '{}'::jsonb check (jsonb_typeof(scope) = 'object'),
  -- 서버 시각. 클라이언트가 보낸 시각을 쓰지 않는다.
  occurred_at timestamptz not null default now(),
  action text not null check (action in ('agree', 'decline', 'withdraw')),
  -- 본인확인 방식·참조(예: 'portone_identity' + 본인인증 id). 이름·전화번호·CI는 넣지 않는다.
  verification_method text,
  verification_reference text,
  linked_order_id text,
  linked_subscription_id text,
  retention_class text not null check (retention_class in ('membership', 'transaction_5y', 'pending_5d')),
  idempotency_key text not null check (length(idempotency_key) between 8 and 300)
);

create unique index if not exists consent_events_idempotency_key_idx on consent_events (idempotency_key);
create index if not exists consent_events_subject_type_idx on consent_events (subject_user_id, consent_type, occurred_at desc);
create index if not exists consent_events_retention_idx on consent_events (retention_class, occurred_at);

-- 삽입 검사: 대상(회원 또는 임시 대상)이 있어야 한다. 보호자 동의면 보호자 참조가 있어야 한다.
create or replace function public.consent_events_check_insert()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.subject_user_id is null and (new.pending_subject_id is null or new.pending_subject_id = '') then
    raise exception 'consent_events: subject_user_id or pending_subject_id is required' using errcode = '23514';
  end if;
  if new.actor_type = 'guardian' and (new.guardian_reference is null or new.guardian_reference = '') then
    raise exception 'consent_events: guardian_reference is required for guardian events' using errcode = '23514';
  end if;
  new.occurred_at := now();
  return new;
end;
$$;

drop trigger if exists consent_events_check_insert on consent_events;
create trigger consent_events_check_insert
  before insert on consent_events
  for each row execute function public.consent_events_check_insert();

-- 추가만 한다(append-only). 예외는 위 설계 주석 두 가지뿐이다.
create or replace function public.consent_events_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    -- 회원 탈퇴: FK on delete set null이 subject_user_id만 null로 바꾼다. 다른 컬럼은 그대로여야 한다.
    if old.subject_user_id is not null
       and new.subject_user_id is null
       and (to_jsonb(new) - 'subject_user_id') = (to_jsonb(old) - 'subject_user_id') then
      return new;
    end if;
  elsif tg_op = 'DELETE' then
    -- 보관 기간 만료 파기: consent_events_purge_expired() 안에서만 트랜잭션 로컬 설정을 켠다.
    if current_setting('consent_events.purging', true) = 'on' then
      return old;
    end if;
  end if;
  raise exception 'consent_events is append-only (% not allowed)', tg_op using errcode = '42501';
end;
$$;

drop trigger if exists consent_events_no_update_delete on consent_events;
create trigger consent_events_no_update_delete
  before update or delete on consent_events
  for each row execute function public.consent_events_append_only();

drop trigger if exists consent_events_no_truncate on consent_events;
create trigger consent_events_no_truncate
  before truncate on consent_events
  for each statement execute function public.consent_events_append_only();

-- 보관 기간 만료 파기(POLICY §6). 지운 행 수를 돌려준다.
--   - membership: 회원이 탈퇴해 subject_user_id가 null이 된 행(임시 대상도 없음). 별도 보관 근거가 없으므로 파기한다.
--   - transaction_5y: occurred_at부터 5년이 지난 행.
--   - pending_5d: 회원으로 이어지지 않은(subject_user_id null) 임시 대상 행 중 occurred_at부터 5일이 지난 행.
-- 실행 주기·자동화는 정하지 않았다(결정 필요). 오너가 SQL Editor에서 `select public.consent_events_purge_expired();`로 실행할 수 있다.
create or replace function public.consent_events_purge_expired(p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted int;
begin
  perform set_config('consent_events.purging', 'on', true);
  delete from consent_events
  where (retention_class = 'membership' and subject_user_id is null and pending_subject_id is null)
     or (retention_class = 'transaction_5y' and occurred_at < p_now - interval '5 years')
     or (retention_class = 'pending_5d' and subject_user_id is null and occurred_at < p_now - interval '5 days');
  get diagnostics v_deleted = row_count;
  perform set_config('consent_events.purging', 'off', true);
  return v_deleted;
end;
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. legal_notice_deliveries — 법정 고지 메일(예: 12/22 개정 안내) 회원당 1회 발송 기록.
--    (notice_id, user_id) 고유: 먼저 'sending' 행을 넣은 쪽만 발송한다(동시 tick에서도 한 번).
--    수신 주소 원문은 저장하지 않는다(email_hash = 소문자 주소의 sha256 hex). 회원 탈퇴 시 함께 지운다.
create table if not exists legal_notice_deliveries (
  id bigint generated always as identity primary key,
  notice_id text not null check (length(notice_id) between 1 and 64),
  user_id uuid not null references auth.users(id) on delete cascade,
  email_hash text,
  -- sending: 발송 시도 중(결과를 모르면 자동 재시도하지 않는다) / sent / retry: 재시도 가능 실패 / failed: 재시도 불가 실패
  status text not null check (status in ('sending', 'sent', 'retry', 'failed')),
  attempts int not null default 1 check (attempts >= 0),
  attempted_at timestamptz not null default now(),
  sent_at timestamptz,
  -- 오류 종류 코드만(예: 'server 503'). 수신 주소·응답 본문은 넣지 않는다.
  error text check (error is null or length(error) <= 200),
  provider_request_id text,
  created_at timestamptz not null default now(),
  unique (notice_id, user_id)
);

create index if not exists legal_notice_deliveries_status_idx on legal_notice_deliveries (notice_id, status);

-- ───────────────────────────────────────────────────────────────────────────
-- 3. RLS·권한 — 클라이언트 권한 없음. service_role만.
alter table public.consent_events enable row level security;
alter table public.legal_notice_deliveries enable row level security;
revoke all on table public.consent_events from anon, authenticated;
revoke all on table public.legal_notice_deliveries from anon, authenticated;
-- service_role도 기본 권한(Supabase 기본 grant all)을 먼저 모두 회수하고 select·insert만 다시 준다 —
-- 위 설계 주석의 "service_role도 막힌다"가 트리거뿐 아니라 권한 수준에서도 참이 되게 한다(update·delete·truncate 권한 없음).
revoke all on table public.consent_events from service_role;
grant select, insert on table public.consent_events to service_role;
grant all on table public.legal_notice_deliveries to service_role;

revoke execute on function public.consent_events_purge_expired(timestamptz) from public, anon, authenticated;
grant execute on function public.consent_events_purge_expired(timestamptz) to service_role;

commit;
