-- Disposable qualification candidate. The three NOLOGIN request roles need a
-- separately provisioned native binding before any real activation.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';

-- Closing the table-lock boundary before installing guards ensures earlier
-- transactions either settle before cutover or the entire activation aborts.
LOCK TABLE public.tweet_pattern_review_items, public.news_feed_items,
 public.news_feed_item_players, public.tweet_projection_reports,
 public.goalie_projection_commit_receipts, public.news_automation_ownership,
 public.news_automation_suggestions IN ACCESS EXCLUSIVE MODE;

CREATE ROLE fhfh_epoch_ingest NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE fhfh_epoch_automatic NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE fhfh_epoch_editor NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE fhfh_epoch_sync_exec NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE fhfh_epoch_auto_exec NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE fhfh_epoch_editor_exec NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE fhfh_epoch_attribution_exec NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;

CREATE SCHEMA fhfh_goalie_epoch_v1;
REVOKE ALL ON SCHEMA fhfh_goalie_epoch_v1 FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA fhfh_goalie_epoch_v1 TO fhfh_epoch_ingest, fhfh_epoch_automatic, fhfh_epoch_editor;
GRANT USAGE,CREATE ON SCHEMA fhfh_goalie_epoch_v1 TO fhfh_epoch_sync_exec,fhfh_epoch_auto_exec,fhfh_epoch_editor_exec,fhfh_epoch_attribution_exec;
GRANT USAGE ON SCHEMA public TO fhfh_epoch_ingest,fhfh_epoch_editor,fhfh_epoch_sync_exec,fhfh_epoch_auto_exec,fhfh_epoch_editor_exec,fhfh_epoch_attribution_exec;

-- This trigger is SECURITY INVOKER by design. The real connection principal
-- remains SESSION_USER through SET ROLE and through nested definer functions.
CREATE FUNCTION fhfh_goalie_epoch_v1.require_writer() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  machine boolean := session_user='fhfh_epoch_automatic' AND current_user='fhfh_epoch_auto_exec';
  editor boolean := session_user='fhfh_epoch_editor' AND current_user IN ('fhfh_epoch_editor','fhfh_epoch_editor_exec');
  source_sync boolean := session_user IN ('fhfh_epoch_automatic','fhfh_epoch_editor') AND current_user='fhfh_epoch_sync_exec';
  ingest boolean := session_user='fhfh_epoch_ingest' AND current_user='fhfh_epoch_ingest';
  authorized boolean := false;
  source_fields constant text[] := array[
    'primaryTextSource','originalPrimaryTextSource','preferredQuotedAttribution','tweetPostedLabel',
    'sourceRowStatus','wrapperAuthorName','wrapperAuthorHandle','quotedAuthorName','quotedAuthorHandle',
    'quotedTweetId','quotedTweetUrl','retainedInterpretation','intakeRosterEvidence','retainedGameId',
    'createdAtLabel','sourceProcessingStatus'
  ];
BEGIN
  -- Runtime principals never acquire a bulk-reset path.
  IF tg_op <> 'TRUNCATE' THEN
    CASE tg_relid
    WHEN 'public.tweet_projection_reports'::regclass THEN
      authorized:=(ingest AND tg_op='INSERT')
        OR (session_user='fhfh_epoch_ingest' AND current_user='fhfh_epoch_attribution_exec' AND tg_op='UPDATE');
    WHEN 'public.goalie_projection_commit_receipts'::regclass THEN
      authorized:=session_user='fhfh_epoch_ingest' AND tg_op='INSERT'
        AND current_user=(SELECT pg_get_userbyid(proowner) FROM pg_proc
          WHERE oid='public.acknowledge_goalie_projection_commits_v1(jsonb)'::regprocedure);
    WHEN 'public.news_feed_items'::regclass THEN
      authorized:=(machine OR (editor AND current_user='fhfh_epoch_editor_exec')) AND tg_op IN ('INSERT','UPDATE');
      IF editor AND current_user='fhfh_epoch_editor' THEN
        IF tg_op='INSERT' THEN
          authorized:=new.source_review_item_id IS NULL;
        ELSIF tg_op='UPDATE' THEN
          authorized:=old.source_review_item_id IS NULL AND new.source_review_item_id IS NULL;
        END IF;
      END IF;
    WHEN 'public.news_feed_item_players'::regclass THEN
      authorized:=(machine OR (editor AND current_user='fhfh_epoch_editor_exec')) AND tg_op IN ('INSERT','UPDATE','DELETE');
      IF editor AND current_user='fhfh_epoch_editor' THEN
        IF tg_op='INSERT' THEN
          authorized:=EXISTS(SELECT 1 FROM public.news_feed_items WHERE id=new.news_item_id
                             AND source_review_item_id IS NULL FOR SHARE);
        ELSIF tg_op='DELETE' THEN
          authorized:=EXISTS(SELECT 1 FROM public.news_feed_items WHERE id=old.news_item_id
                             AND source_review_item_id IS NULL FOR SHARE);
        END IF;
      END IF;
    WHEN 'public.news_automation_ownership'::regclass THEN
      authorized:=(machine AND tg_op IN ('INSERT','UPDATE'))
        OR (session_user IN ('fhfh_epoch_automatic','fhfh_epoch_editor') AND tg_op='DELETE'
          AND current_user=(SELECT pg_get_userbyid(proowner) FROM pg_proc
            WHERE oid='public.invalidate_ordinary_news_ownership_v1()'::regprocedure));
    WHEN 'public.news_automation_suggestions'::regclass THEN
      authorized:=machine AND tg_op IN ('INSERT','UPDATE');
    WHEN 'public.tweet_pattern_review_items'::regclass THEN
      IF editor AND tg_op='INSERT' THEN
        authorized:=current_user='fhfh_epoch_editor' AND new.source_table='x_timeline_shadow_posts'
          AND new.review_status='pending' AND new.reviewed_at IS NULL AND new.reviewed_category IS NULL
          AND new.reviewed_subcategory IS NULL AND new.notes IS NULL
          AND new.review_assignments='[]'::jsonb AND new.selected_highlights='[]'::jsonb
          AND new.source_row_key ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
          AND EXISTS(SELECT 1 FROM public.x_timeline_shadow_posts sh
            WHERE sh.id=new.source_row_key::uuid
             AND (sh.tweet_id,sh.source_group,sh.source_key,sh.source_account,sh.link_to_tweet,sh.link_to_tweet,
                  sh.quoted_tweet_id,sh.tweet_created_at,coalesce(sh.full_text,sh.text),sh.text,sh.quoted_text,
                  jsonb_build_object('shadowPostId',sh.id,'shadowPostKind',sh.post_kind))
                 IS NOT DISTINCT FROM (new.tweet_id,new.source_group,new.source_key,new.source_account,new.tweet_url,new.source_url,
                  new.quoted_tweet_id,new.source_created_at,new.review_text,new.raw_text,new.quoted_text,new.metadata));
      ELSIF editor THEN
        authorized:=tg_op='UPDATE';
      ELSIF source_sync AND tg_op='INSERT' THEN
        authorized:=new.review_status='pending' AND new.reviewed_at IS NULL AND new.reviewed_category IS NULL
          AND new.reviewed_subcategory IS NULL AND new.notes IS NULL
          AND new.review_assignments='[]'::jsonb AND new.selected_highlights='[]'::jsonb
          AND new.metadata-source_fields='{}'::jsonb;
      ELSIF source_sync AND tg_op='UPDATE' THEN
        -- BEFORE INSERT precedes ON CONFLICT: the proposed INSERT can already
        -- carry a new source_only marker. Keep the durable target's authority.
        new.metadata:=(new.metadata-'goalieNewsReviewCustody')
          || CASE WHEN old.metadata ? 'goalieNewsReviewCustody'
             THEN jsonb_build_object('goalieNewsReviewCustody',old.metadata->'goalieNewsReviewCustody')
             ELSE '{}'::jsonb END;
        authorized:=(new.review_status,new.reviewed_at,new.reviewed_category,new.reviewed_subcategory,
                     new.notes,new.review_assignments,new.selected_highlights,new.metadata-source_fields)
          IS NOT DISTINCT FROM (old.review_status,old.reviewed_at,old.reviewed_category,old.reviewed_subcategory,
                               old.notes,old.review_assignments,old.selected_highlights,old.metadata-source_fields);
      ELSIF machine AND tg_op='UPDATE' THEN
        authorized:=old.review_status='pending' AND old.metadata->>'goalieNewsReviewCustody'='source_only'
          AND (to_jsonb(new)-array['review_assignments','selected_highlights','updated_at'])
              IS NOT DISTINCT FROM (to_jsonb(old)-array['review_assignments','selected_highlights','updated_at']);
      END IF;
    ELSE
      authorized:=false;
    END CASE;
  END IF;
  IF NOT coalesce(authorized,false) THEN
    RAISE EXCEPTION 'Retired or mismatched protected writer' USING ERRCODE='42501';
  END IF;
  IF tg_op='DELETE' THEN RETURN old; END IF;
  RETURN new;
END;
$$;
REVOKE ALL ON FUNCTION fhfh_goalie_epoch_v1.require_writer() FROM PUBLIC,anon,authenticated,service_role;

DO $guard$
DECLARE target regclass;
BEGIN
  FOREACH target IN ARRAY ARRAY['public.tweet_pattern_review_items'::regclass,
    'public.news_feed_items'::regclass,'public.news_feed_item_players'::regclass,
    'public.tweet_projection_reports'::regclass,'public.goalie_projection_commit_receipts'::regclass,
    'public.news_automation_ownership'::regclass,'public.news_automation_suggestions'::regclass]
  LOOP
    -- The review gate must run before the installed custody tracker decorates NEW.
    EXECUTE format('CREATE TRIGGER a_epoch_writer BEFORE INSERT OR UPDATE OR DELETE ON %s
      FOR EACH ROW EXECUTE FUNCTION fhfh_goalie_epoch_v1.require_writer()',target);
    EXECUTE format('CREATE TRIGGER a_epoch_no_runtime_truncate BEFORE TRUNCATE ON %s
      FOR EACH STATEMENT EXECUTE FUNCTION fhfh_goalie_epoch_v1.require_writer()',target);
    EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER a_epoch_writer',target);
    EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER a_epoch_no_runtime_truncate',target);
  END LOOP;
END
$guard$;

-- Grant ordinary reads only to a caller that already requires these inputs.
-- Runtime routes may retain the legacy credential for reads/site operations.
GRANT SELECT ON public.tweet_projection_reports,public.goalie_projection_commit_receipts,
 public.tweet_projection_reports_with_goalie_receipts TO fhfh_epoch_ingest;
GRANT INSERT(report_key,team_id,game_id,report_date,published_at,received_at,interpretation_version,payload)
 ON public.tweet_projection_reports TO fhfh_epoch_ingest;
CREATE POLICY epoch_ingest_projection_read ON public.tweet_projection_reports FOR SELECT TO fhfh_epoch_ingest USING(true);
CREATE POLICY epoch_ingest_projection_insert ON public.tweet_projection_reports FOR INSERT TO fhfh_epoch_ingest WITH CHECK(true);
CREATE POLICY epoch_ingest_receipt_read ON public.goalie_projection_commit_receipts FOR SELECT TO fhfh_epoch_ingest USING(true);
GRANT EXECUTE ON FUNCTION public.acknowledge_goalie_projection_commits_v1(jsonb) TO fhfh_epoch_ingest;

GRANT SELECT,INSERT,UPDATE ON public.tweet_pattern_review_items TO fhfh_epoch_sync_exec;
CREATE POLICY epoch_sync_review ON public.tweet_pattern_review_items TO fhfh_epoch_sync_exec USING(true) WITH CHECK(true);
GRANT EXECUTE ON FUNCTION public.sync_tweet_review_sources_v1(jsonb) TO fhfh_epoch_sync_exec;

GRANT SELECT,UPDATE(review_assignments,selected_highlights,updated_at)
 ON public.tweet_pattern_review_items TO fhfh_epoch_auto_exec;
CREATE POLICY epoch_auto_review ON public.tweet_pattern_review_items TO fhfh_epoch_auto_exec USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE ON public.news_feed_items TO fhfh_epoch_auto_exec,fhfh_epoch_editor_exec;
GRANT SELECT ON public.news_feed_items TO fhfh_epoch_editor;
GRANT INSERT(source_tweet_id,source_url,tweet_url,source_label,source_account,team_id,team_abbreviation,
 headline,blurb,category,subcategory,card_status,observed_at,published_at,metadata,updated_at,created_at),
 UPDATE(source_tweet_id,source_url,tweet_url,source_label,source_account,team_id,team_abbreviation,
 headline,blurb,category,subcategory,card_status,observed_at,published_at,metadata,updated_at)
 ON public.news_feed_items TO fhfh_epoch_editor;
CREATE POLICY epoch_news_card ON public.news_feed_items TO fhfh_epoch_auto_exec,fhfh_epoch_editor,fhfh_epoch_editor_exec USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,DELETE ON public.news_feed_item_players TO fhfh_epoch_auto_exec,fhfh_epoch_editor_exec;
GRANT SELECT,DELETE,INSERT(news_item_id,player_id,player_name,team_id,role,created_at,updated_at)
 ON public.news_feed_item_players TO fhfh_epoch_editor;
CREATE POLICY epoch_news_player ON public.news_feed_item_players TO fhfh_epoch_auto_exec,fhfh_epoch_editor,fhfh_epoch_editor_exec USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE ON public.news_automation_ownership,public.news_automation_suggestions TO fhfh_epoch_auto_exec;
GRANT SELECT ON public.news_automation_ownership,public.news_automation_suggestions TO fhfh_epoch_editor_exec;
CREATE POLICY epoch_auto_ownership ON public.news_automation_ownership TO fhfh_epoch_auto_exec USING(true) WITH CHECK(true);
CREATE POLICY epoch_auto_suggestions ON public.news_automation_suggestions TO fhfh_epoch_auto_exec USING(true) WITH CHECK(true);
CREATE POLICY epoch_editor_reads_ownership ON public.news_automation_ownership FOR SELECT TO fhfh_epoch_editor_exec USING(true);
CREATE POLICY epoch_editor_reads_suggestions ON public.news_automation_suggestions FOR SELECT TO fhfh_epoch_editor_exec USING(true);

GRANT SELECT,UPDATE(review_status,reviewed_category,reviewed_subcategory,selected_highlights,review_assignments,notes,metadata,reviewed_at,updated_at)
 ON public.tweet_pattern_review_items TO fhfh_epoch_editor,fhfh_epoch_editor_exec;
CREATE POLICY epoch_editor_review ON public.tweet_pattern_review_items TO fhfh_epoch_editor,fhfh_epoch_editor_exec USING(true) WITH CHECK(true);
GRANT INSERT(dedupe_key,source_table,source_row_key,source_group,source_key,source_account,source_handle,
 source_created_at,tweet_id,tweet_url,source_url,quoted_tweet_id,team_id,team_abbreviation,
 parser_classification,parser_filter_status,parser_filter_reason,review_text,raw_text,quoted_text,metadata)
 ON public.tweet_pattern_review_items TO fhfh_epoch_editor;
GRANT SELECT(id,tweet_id,source_group,source_key,source_account,link_to_tweet,quoted_tweet_id,
 tweet_created_at,full_text,text,quoted_text,post_kind) ON public.x_timeline_shadow_posts TO fhfh_epoch_editor;
CREATE POLICY epoch_editor_validates_shadow ON public.x_timeline_shadow_posts FOR SELECT TO fhfh_epoch_editor USING(true);

GRANT EXECUTE ON FUNCTION public.same_confirmed_goalie_review_v1(public.tweet_pattern_review_items,public.tweet_pattern_review_items,text,text,bigint,integer),
 public.same_ordinary_news_source_v1(public.tweet_pattern_review_items,public.tweet_pattern_review_items,text),
 public.lock_news_source_keys_v1(text[]),public.news_automatic_highlights_v1(jsonb),
 public.write_linked_goalie_news_v1(text,jsonb,jsonb,jsonb)
 TO fhfh_epoch_auto_exec,fhfh_epoch_editor_exec;
GRANT EXECUTE ON FUNCTION public.write_automatic_linked_news_v1(jsonb,jsonb,jsonb,jsonb,jsonb) TO fhfh_epoch_auto_exec;

CREATE FUNCTION fhfh_goalie_epoch_v1.sync_sources(p_rows jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF session_user NOT IN ('fhfh_epoch_automatic','fhfh_epoch_editor') THEN
   RAISE EXCEPTION 'Source sync connection required' USING ERRCODE='42501';
 END IF;
 PERFORM public.sync_tweet_review_sources_v1(p_rows);
END;
$$;
CREATE FUNCTION fhfh_goalie_epoch_v1.write_ordinary(p_expected_review jsonb,p_expected_existing jsonb,p_card jsonb,p_players jsonb,p_assignments jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF session_user <> 'fhfh_epoch_automatic' THEN RAISE EXCEPTION 'Automatic connection required' USING ERRCODE='42501'; END IF;
 RETURN public.write_automatic_linked_news_v1(p_expected_review,p_expected_existing,p_card,p_players,p_assignments);
END;
$$;
CREATE FUNCTION fhfh_goalie_epoch_v1.write_starter(p_expected_review jsonb,p_card jsonb,p_players jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF session_user <> 'fhfh_epoch_automatic' THEN RAISE EXCEPTION 'Automatic connection required' USING ERRCODE='42501'; END IF;
 RETURN public.write_linked_goalie_news_v1('automatic_starter',p_expected_review,p_card,p_players);
END;
$$;
CREATE FUNCTION fhfh_goalie_epoch_v1.write_editor(p_mode text,p_expected_review jsonb,p_card jsonb,p_players jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF session_user <> 'fhfh_epoch_editor' OR p_mode IS NULL OR p_mode NOT IN ('manual_linked','manual_linked_existing') THEN
   RAISE EXCEPTION 'Editor connection and manual mode required' USING ERRCODE='42501';
 END IF;
 RETURN public.write_linked_goalie_news_v1(p_mode,p_expected_review,p_card,p_players);
END;
$$;
GRANT SELECT,UPDATE(payload,published_at,report_date,game_id,attribution_attempts,attribution_next_attempt_at)
 ON public.tweet_projection_reports TO fhfh_epoch_attribution_exec;
GRANT SELECT ON public.goalie_projection_commit_receipts TO fhfh_epoch_attribution_exec;
CREATE POLICY epoch_attr_projection ON public.tweet_projection_reports TO fhfh_epoch_attribution_exec USING(true) WITH CHECK(true);
CREATE POLICY epoch_attr_receipts ON public.goalie_projection_commit_receipts FOR SELECT TO fhfh_epoch_attribution_exec USING(true);

CREATE FUNCTION fhfh_goalie_epoch_v1.settle_attribution_v1(
 p_key text,p_expected_payload jsonb,p_expected_attempts integer,p_original_url text,
 p_original_id text,p_original_published_at timestamptz
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE prior public.tweet_projection_reports%rowtype; original_date date; original_game bigint; payload_after jsonb;
BEGIN
 IF session_user <> 'fhfh_epoch_ingest' THEN RAISE EXCEPTION 'Intake connection required' USING ERRCODE='42501'; END IF;
 SELECT * INTO prior FROM public.tweet_projection_reports WHERE report_key=p_key FOR UPDATE;
 IF NOT FOUND OR prior.payload IS DISTINCT FROM p_expected_payload
  OR prior.attribution_attempts IS DISTINCT FROM p_expected_attempts OR prior.attribution_attempts>=8
  OR prior.received_at<statement_timestamp()-interval '7 days'
  OR prior.payload->>'originalUrl' IS NOT NULL OR nullif(prior.payload#>>'{provenance,relayTweetId}','') IS NULL
  OR prior.payload#>>'{provenance,attributionStatus}'='resolved' THEN RETURN 'stale'; END IF;
 IF prior.payload @? '$.interpretation.events[*] ? (@.goalieNamedBackupPair == true || @.goalieObservationContinuation == true)'
  OR prior.payload#>>'{interpretation,clubGoalieGraphic}' IS NOT NULL
  OR EXISTS(SELECT 1 FROM public.goalie_projection_commit_receipts WHERE report_key=p_key)
 THEN RETURN 'protected'; END IF;
 IF p_original_url IS NULL AND p_original_id IS NULL AND p_original_published_at IS NULL THEN
  UPDATE public.tweet_projection_reports SET attribution_attempts=prior.attribution_attempts+1,
    attribution_next_attempt_at=clock_timestamp()+interval '6 hours' WHERE report_key=p_key;
  RETURN 'scheduled';
 END IF;
 IF p_original_url IS NULL OR p_original_id IS NULL OR p_original_published_at IS NULL
  OR p_original_id !~ '^[0-9]{15,24}$'
  OR p_original_url !~ ('^https://x\.com/[A-Za-z0-9_]{1,15}/status/'||p_original_id||'$')
  OR p_original_published_at>prior.received_at THEN
  RAISE EXCEPTION 'Malformed attribution receipt' USING ERRCODE='22023';
 END IF;
 original_date:=(p_original_published_at AT TIME ZONE 'America/New_York')::date;
 original_game:=CASE WHEN original_date=prior.report_date THEN prior.game_id END;
 payload_after:=prior.payload||jsonb_build_object('originalUrl',p_original_url,'publishedAt',p_original_published_at,
   'originalPublishedAt',p_original_published_at,'date',original_date,'gameId',original_game,
   'provenance',(prior.payload->'provenance')||jsonb_build_object('originalTweetId',p_original_id,'attributionStatus','resolved'));
 UPDATE public.tweet_projection_reports SET payload=payload_after,published_at=p_original_published_at,
   report_date=original_date,game_id=original_game,attribution_attempts=prior.attribution_attempts+1,
   attribution_next_attempt_at=clock_timestamp()+interval '6 hours' WHERE report_key=p_key;
 RETURN 'resolved';
END;
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA fhfh_goalie_epoch_v1 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION fhfh_goalie_epoch_v1.sync_sources(jsonb) TO fhfh_epoch_automatic,fhfh_epoch_editor;
GRANT EXECUTE ON FUNCTION fhfh_goalie_epoch_v1.write_ordinary(jsonb,jsonb,jsonb,jsonb,jsonb),
 fhfh_goalie_epoch_v1.write_starter(jsonb,jsonb,jsonb) TO fhfh_epoch_automatic;
GRANT EXECUTE ON FUNCTION fhfh_goalie_epoch_v1.write_editor(text,jsonb,jsonb,jsonb) TO fhfh_epoch_editor;
GRANT EXECUTE ON FUNCTION fhfh_goalie_epoch_v1.settle_attribution_v1(text,jsonb,integer,text,text,timestamptz) TO fhfh_epoch_ingest;
GRANT fhfh_epoch_sync_exec,fhfh_epoch_auto_exec,fhfh_epoch_editor_exec,fhfh_epoch_attribution_exec TO CURRENT_USER;
ALTER FUNCTION fhfh_goalie_epoch_v1.sync_sources(jsonb) OWNER TO fhfh_epoch_sync_exec;

ALTER FUNCTION fhfh_goalie_epoch_v1.write_ordinary(jsonb,jsonb,jsonb,jsonb,jsonb) OWNER TO fhfh_epoch_auto_exec;

ALTER FUNCTION fhfh_goalie_epoch_v1.write_starter(jsonb,jsonb,jsonb) OWNER TO fhfh_epoch_auto_exec;

ALTER FUNCTION fhfh_goalie_epoch_v1.write_editor(text,jsonb,jsonb,jsonb) OWNER TO fhfh_epoch_editor_exec;

-- A legacy attribution job has no mutation authority. The replacement
-- accepts the exact current pending revision and binds only the proven origin.
ALTER FUNCTION fhfh_goalie_epoch_v1.settle_attribution_v1(text,jsonb,integer,text,text,timestamptz) OWNER TO fhfh_epoch_attribution_exec;

REVOKE CREATE ON SCHEMA fhfh_goalie_epoch_v1 FROM fhfh_epoch_sync_exec,fhfh_epoch_auto_exec,fhfh_epoch_editor_exec,fhfh_epoch_attribution_exec;
REVOKE fhfh_epoch_sync_exec,fhfh_epoch_auto_exec,fhfh_epoch_editor_exec,fhfh_epoch_attribution_exec FROM CURRENT_USER;
COMMIT;
