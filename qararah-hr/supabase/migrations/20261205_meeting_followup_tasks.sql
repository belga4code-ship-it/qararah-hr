begin;

create table if not exists public.meeting_followup_tasks (
  id uuid primary key default gen_random_uuid(),
  task_no integer not null unique check (task_no > 0),
  title text not null,
  description text not null default '',
  responsibles text[] not null default '{}'::text[],
  status text not null default 'not_started'
    check (status in ('not_started', 'in_progress', 'complete', 'blocked')),
  due_date date,
  completion_notes text not null default '',
  blocker_reason text not null default '',
  next_action text not null default '',
  evidence text not null default '',
  updated_by uuid references public.profiles(id) on delete set null,
  updated_by_name text,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint meeting_followup_title_length check (length(title) between 1 and 250),
  constraint meeting_followup_text_lengths check (
    length(description) <= 4000 and length(completion_notes) <= 4000 and
    length(blocker_reason) <= 2000 and length(next_action) <= 2000 and
    length(evidence) <= 4000
  )
);

create index if not exists meeting_followup_tasks_status_idx on public.meeting_followup_tasks(status, task_no);
create index if not exists meeting_followup_tasks_due_date_idx on public.meeting_followup_tasks(due_date);

create or replace function public.is_meeting_followup_user()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    join public.branches b on b.id = p.branch_id
    where p.id = auth.uid()
      and b.name = 'الإدارة الرئيسية مصراتة'
  );
$$;

revoke all on function public.is_meeting_followup_user() from public;
grant execute on function public.is_meeting_followup_user() to authenticated;

alter table public.meeting_followup_tasks enable row level security;
revoke all on public.meeting_followup_tasks from anon, authenticated;
grant select on public.meeting_followup_tasks to authenticated;
grant update (responsibles, status, due_date, completion_notes, blocker_reason, next_action, evidence)
  on public.meeting_followup_tasks to authenticated;

drop policy if exists "HQ Misrata can read meeting follow-up tasks" on public.meeting_followup_tasks;
create policy "HQ Misrata can read meeting follow-up tasks"
on public.meeting_followup_tasks for select to authenticated
using (public.is_meeting_followup_user());

drop policy if exists "HQ Misrata can update meeting follow-up tasks" on public.meeting_followup_tasks;
create policy "HQ Misrata can update meeting follow-up tasks"
on public.meeting_followup_tasks for update to authenticated
using (public.is_meeting_followup_user())
with check (public.is_meeting_followup_user());

create or replace function public.stamp_meeting_followup_task_update()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  select p.full_name into new.updated_by_name
  from public.profiles p
  where p.id = auth.uid();
  return new;
end;
$$;

drop trigger if exists stamp_meeting_followup_task_update on public.meeting_followup_tasks;
create trigger stamp_meeting_followup_task_update
before update on public.meeting_followup_tasks
for each row execute function public.stamp_meeting_followup_task_update();

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'meeting_followup_tasks'
    ) then
    alter publication supabase_realtime add table public.meeting_followup_tasks;
  end if;
end;
$$;

insert into public.meeting_followup_tasks(task_no, title, description, responsibles)
values
  (1, 'تجهيز كشف المديونيات', 'إعداد كشف يوضح العميل، المبلغ المتبقي، تاريخ الاستحقاق، مدة التأخير، وآخر متابعة.', array['سعد', 'المالية']),
  (2, 'توزيع مهام التحصيل', 'تعيين موظف مسؤول عن كل مديونية وتسجيل التواصل والإجراء القادم ونتيجة المتابعة.', array['سعد']),
  (3, 'إشعارات المديونيات المتأخرة في المنظومة', 'إضافة تنبيه عند تأخر السداد يتكرر ما دامت المديونية قائمة. دورية التنبيه غير محسومة: كل شهرين أم يوم 2 من كل شهر.', array['التقنية', 'سعد']),
  (4, 'قياس نتائج التحصيل', 'إعداد تقرير يقارن المديونية قبل المتابعة وبعدها، ويبين الأموال المحصلة فعليًا، لا عدد الاتصالات فقط.', array['سعد', 'المالية']),
  (5, 'جدولة المديونيات القديمة', 'إعداد مقترح أقساط شهرية لكل عميل، منفصل عن التعاملات الجديدة، وعرضه للاعتماد.', array['المالية', 'الإدارة']),
  (6, 'تحديد سياسة البيع بالأجل', 'تحديد صلاحيات الموافقة، وحدود الائتمان، والدفعة الأولى، ومواعيد السداد، ثم اعتماد السياسة.', array['الإدارة', 'المالية']),
  (7, 'استكمال توثيق الفواتير وبيانات العملاء', 'مراجعة توقيع العميل على الفواتير، واستكمال بياناته وبيانات التحويلات والأطراف الثالثة، وحصر النواقص.', array['المالية', 'الفروع']),
  (8, 'تحديد آلية سعر الصرف وتكلفة البضاعة', 'تحديد سعر الصرف المستخدم في احتساب تكلفة البضاعة وكيفية التعامل مع تغيّره، وهل تثبت التكلفة أم يعاد احتسابها. عرض مثال عملي قبل التغيير وبعده للاعتماد.', array['أبوالقاسم', 'المالية']),
  (9, 'استكمال أرقام هواتف الزبائن على المنظومة', 'إدخال الأرقام التي جُمعت سابقًا ومراجعة الزبائن المضافين منذ شهر 7، مع إظهار عدد السجلات المكتملة والمتبقية.', array['الفروع']),
  (10, 'تجهيز آلية لتقييم تعامل الموظفين مع الزبائن', 'إعداد نموذج تقييم مختصر وطريقة للتواصل مع الزبائن وآلية لمراجعة النتائج ومعالجة الشكاوى.', array['الإدارة', 'الفروع']),
  (11, 'إعداد خطة المبيعات وأهداف الموظفين', 'تحديد أهداف قابلة للقياس لكل فرع وموظف، مع توضيح أساس زيادة 30% والفترة المستهدفة.', array['إدارة المبيعات']),
  (12, 'إعداد مقترح حوافز المبيعات والتحصيل', 'تحديد طريقة احتساب الحوافز وربطها بالنتائج الفعلية، وخاصة الأموال المحصلة، وعرض المقترح للاعتماد.', array['الإدارة', 'المالية']),
  (13, 'مراجعة الهيكل الإداري للفروع', 'توضيح مسؤوليات وصلاحيات مدير الفرع والمحاسب والخازن وموظفي المبيعات، وتحديد احتياجات التدريب ومعالجة ضعف الأداء.', array['الإدارة']),
  (14, 'تنظيم المتابعة شبه اليومية', 'إنشاء سجل مختصر للمهام والمسؤولين والإنجاز والعوائق والإجراء القادم.', array['مديرو الفروع']),
  (15, 'إعداد خطة تحسين أداء فرع 7', 'إعداد إجراءات قابلة للقياس لتحسين المبيعات وجذب الزبائن والاستفادة من موقع الفرع، ثم عرض النتائج.', array['أحمد']),
  (16, 'حصر المخزون الراكد ووضع خطة تصريف', 'حصر الأصناف التي لم تتحرك منذ 6 شهور وكمياتها وقيمتها وأسباب الركود والإجراء المقترح لكل صنف.', array['المخازن', 'المبيعات']),
  (17, 'متابعة الحضور والانصراف والاستئذان في السيستم الجديد', 'عرض ما نُفذ فعليًا، وإجراء تجربة عملية، وتحديد المشاكل والمتبقي وموعد الإكمال.', array['التقنية', 'الإدارة'])
on conflict (task_no) do nothing;

commit;
