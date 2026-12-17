-- Safe rollback of 20271217090000_help_article_control: drops only the table that migration added. Articles then show as shipped (no archive state).
DROP INDEX IF EXISTS "HelpArticleControl_articleId_createdAt_idx";
DROP TABLE IF EXISTS "HelpArticleControl";
