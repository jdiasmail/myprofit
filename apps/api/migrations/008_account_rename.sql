DROP TRIGGER immutable ON accounts;
-- breakpoint
CREATE TRIGGER immutable BEFORE DELETE OR TRUNCATE ON accounts
FOR EACH STATEMENT EXECUTE FUNCTION prevent_mutation();
-- breakpoint
CREATE TRIGGER immutable_account_identity BEFORE UPDATE OF user_id, id, broker_id ON accounts
FOR EACH STATEMENT EXECUTE FUNCTION prevent_mutation();
-- breakpoint
CREATE FUNCTION audit_account_rename() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit_logs(user_id, action, details)
  VALUES (NEW.user_id, 'account.renamed',
          jsonb_build_object('id', NEW.id, 'previousName', OLD.name, 'name', NEW.name));
  RETURN NEW;
END $$;
-- breakpoint
CREATE TRIGGER account_name_audit AFTER UPDATE OF name ON accounts
FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION audit_account_rename();
