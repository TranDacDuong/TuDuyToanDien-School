BEGIN;
CREATE TABLE public.system_command_failures (
  request_key text PRIMARY KEY,
  parent_id uuid,
  month date,
  reason text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.system_command_failures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.system_command_failures FROM PUBLIC,anon,authenticated;

ALTER FUNCTION public.queue_tuition_notice_zalo_command(text,date,text) RENAME TO queue_tuition_notice_command_internal;
REVOKE ALL ON FUNCTION public.queue_tuition_notice_command_internal(text,date,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.queue_tuition_notice_zalo_command(p_uid text,p_month date,p_external_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb; recipient uuid; explanation text;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
 IF p_uid IS NULL OR p_external_id IS NULL OR p_uid!~'^[0-9]{1,30}$' OR p_external_id!~'^[0-9]{1,40}$'
 THEN RAISE EXCEPTION 'Invalid self command'; END IF;
 SELECT audience_user_id INTO recipient FROM public.zalo_verified_links WHERE zalo_uid=p_uid AND enabled;
 BEGIN
  result:=public.queue_tuition_notice_command_internal(p_uid,p_month,p_external_id);
 EXCEPTION WHEN OTHERS THEN
  explanation:=CASE SQLERRM
    WHEN 'Cuộc trò chuyện chưa liên kết đúng phụ huynh' THEN 'Hội thoại chưa liên kết với tài khoản phụ huynh trên MindUp. Kiểm tra liên kết Zalo trong Hệ thống.'
    WHEN 'Tháng học phí không hợp lệ' THEN 'Tháng yêu cầu nằm ngoài khoảng được phép gửi. Kiểm tra tháng trong lệnh #hocphi.'
    ELSE 'Supabase không xử lý được yêu cầu học phí (mã '||SQLSTATE||'). Kiểm tra nhật ký Supabase theo thời điểm này.'
  END;
  result:=jsonb_build_object('queued',0,'reason',explanation);
 END;
 IF (result->>'queued')='0' THEN
  explanation:=coalesce(explanation,result->>'reason');
  IF explanation='Không có học phí còn thiếu đủ điều kiện gửi.' THEN
   IF EXISTS(SELECT 1 FROM public.parent_students ps JOIN public.users s ON s.id=ps.student_id
     WHERE ps.parent_id=recipient AND ps.revoked_at IS NULL
       AND regexp_replace(coalesce(s.phone,''),'[^0-9]','','g') !~ '^(0[0-9]{9}|84[0-9]{9})$'
       AND jsonb_array_length(public.tuition_debt_snapshot(s.id,p_month))>0) THEN
    explanation:='Học sinh có khoản cần thu nhưng số điện thoại thanh toán thiếu hoặc sai định dạng. Cập nhật số đúng trong Hệ thống → Học sinh, rồi gửi lại #hocphi.';
   ELSE
    RETURN result;
   END IF;
  END IF;
  IF explanation IS NOT NULL THEN
   INSERT INTO public.system_command_failures(request_key,parent_id,month,reason)
    VALUES(p_uid||':'||p_external_id,recipient,p_month,explanation) ON CONFLICT DO NOTHING;
   result:=result||jsonb_build_object('reason',explanation);
  END IF;
 END IF;
 RETURN result;
END;$$;
REVOKE ALL ON FUNCTION public.queue_tuition_notice_zalo_command(text,date,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_tuition_notice_zalo_command(text,date,text) TO service_role;

CREATE FUNCTION public.list_system_operational_errors(p_source text DEFAULT NULL,p_offset int DEFAULT 0)
RETURNS TABLE(source text, occurred_at timestamptz, subject text, detail text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_admin_actor() THEN RAISE EXCEPTION 'Admin required'; END IF;
 RETURN QUERY SELECT e.source,e.occurred_at,e.subject,e.detail FROM (
  SELECT 'command'::text source,f.occurred_at,
    concat_ws(' · ','#hocphi '||to_char(f.month,'MM/YYYY'),u.full_name) subject,f.reason detail,f.request_key key
  FROM public.system_command_failures f LEFT JOIN public.users u ON u.id=f.parent_id WHERE p_source IS NULL OR p_source='command'
  UNION ALL
  SELECT 'zalo',j.updated_at,concat_ws(' · ',CASE j.category
    WHEN 'campaign' THEN 'Thông báo hàng loạt'
    WHEN 'tuition' THEN 'Học phí'
    WHEN 'attendance' THEN 'Điểm danh'
    WHEN 'score' THEN 'Kết quả kiểm tra'
    ELSE 'Tin nhắn' END,u.full_name),
    coalesce(nullif(j.error_message,''),'Lượt gửi chưa hoàn tất. Mở Trạng thái đợt gửi để đối chiếu.'),j.id::text
  FROM public.zalo_send_batch_items j LEFT JOIN public.users u ON u.id=j.parent_id
  WHERE (p_source IS NULL OR p_source='zalo') AND j.status IN ('failed','uncertain','not_queued')
  UNION ALL
  SELECT 'print',p.created_at,p.filename,coalesce(nullif(p.print_detail,''),
    'Ứng dụng in yêu cầu kiểm tra. Kiểm tra bản lưu trên laptop và hàng đợi Canon trước khi in lại.'),p.id::text
  FROM public.print_requests p WHERE (p_source IS NULL OR p_source='print')
    AND p.status='review'
 ) e ORDER BY e.occurred_at DESC,e.source,e.key LIMIT 50 OFFSET greatest(coalesce(p_offset,0),0);
END;$$;
REVOKE ALL ON FUNCTION public.list_system_operational_errors(text,int) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_system_operational_errors(text,int) TO authenticated;
COMMIT;
