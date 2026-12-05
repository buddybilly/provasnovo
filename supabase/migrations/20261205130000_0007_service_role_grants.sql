-- ============================================================
-- 0007: permissões do service_role nas tabelas do app
-- ============================================================
-- As Edge Functions (generate-questions, correct-discursive)
-- usam a service_role key. O service_role ignora o RLS, mas
-- ainda precisa de GRANT nas tabelas. As migrations 0001-0006
-- concederam acesso apenas ao role authenticated, por isso a
-- função falhava com 42501 "permission denied for table exams"
-- e nenhuma questão era gerada.
-- ============================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO service_role;
