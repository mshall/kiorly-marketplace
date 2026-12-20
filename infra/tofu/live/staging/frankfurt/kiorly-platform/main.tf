# live/staging/frankfurt/kiorly-platform: one product, one environment, one cell (KX-21 §01).
# All behaviour lives in modules/product-stack; this file only binds it to the cell registry and the provider.

locals {
  cells  = jsondecode(file("${path.root}/../../../../../../platform/data-cells.json")).cells
  cell   = "frankfurt"
  region = local.cells[local.cell].awsRegion
}

provider "aws" {
  region              = local.region
  allowed_account_ids = [var.aws_account_id]

  default_tags {
    tags = {
      Product          = "kiorex-platform"
      Env              = "staging"
      Owner            = "platform-team"
      CostCenter       = "kiorex-platform"
      ManagedBy        = "opentofu"
      KiorlyHostCell   = local.cell
      KiorlyDataRegion = local.region
    }
  }
}

# CloudFront certificates (ACM) and the WAF web ACL must live in us-east-1.
provider "aws" {
  alias               = "us_east_1"
  region              = "us-east-1"
  allowed_account_ids = [var.aws_account_id]

  default_tags {
    tags = {
      Product          = "kiorex-platform"
      Env              = "staging"
      Owner            = "platform-team"
      CostCenter       = "kiorex-platform"
      ManagedBy        = "opentofu"
      KiorlyHostCell   = local.cell
      KiorlyDataRegion = local.region
    }
  }
}

module "kiorly_platform" {
  source    = "../../../../modules/product-stack"
  providers = { aws = aws, aws.us_east_1 = aws.us_east_1 }

  product    = "kiorex-platform"
  env        = "staging"
  cell       = local.cell # precondition: provider region must equal data-cells.json
  cells      = local.cells
  stack_role = "kiorex-marketplace-cell"
  image_tag  = var.git_sha

  domain    = var.domain
  zone_name = var.zone_name

  api      = var.api
  db       = var.db
  uploads  = var.uploads
  env_vars = var.env_vars

  runtime_secrets            = var.runtime_secrets
  enable_database            = var.enable_database
  enable_uploads             = var.enable_uploads
  enable_cdn                 = var.enable_cdn
  enable_seed_lambda         = var.enable_seed_lambda
  enable_demo_seed           = var.enable_demo_seed
  seed_ensure_demo_passwords = var.seed_ensure_demo_passwords
  demo_seed_env              = var.demo_seed_env
  enable_email               = var.enable_email
  email_domain               = var.email_domain
  dmarc_report_address       = var.dmarc_report_address
  enable_opensearch          = var.enable_opensearch
  enable_redis               = var.enable_redis
  opensearch                 = var.opensearch
  redis                      = var.redis

  waf_enabled                = var.waf_enabled
  waf_rules                  = jsondecode(file("${path.root}/../../../../../../platform/waf-rules.json"))
  use_cmk                    = var.use_cmk
  openai_secret_name         = var.openai_secret_name
  generated_secrets          = var.generated_secrets
  placeholder_secrets        = var.placeholder_secrets
  lead_signing_secret        = var.lead_signing_secret
  lead_signing_secret_inject = var.lead_signing_secret_inject

  growth_link_token_secret        = var.growth_link_token_secret
  growth_link_token_secret_inject = var.growth_link_token_secret_inject
  scheduled_jobs                  = var.scheduled_jobs
  safety_alerts                   = var.safety_alerts

  alarm_emails          = var.alarm_emails
  alarm_webhook_urls    = var.alarm_webhook_urls
  log_retention_days    = var.log_retention_days
  budget_usd            = var.budget_usd
  observability_enabled = var.observability_enabled
}

# Module label rename: same resources, new address. No resource is replaced (tofu plan must show "moved" lines and zero add/destroy).
moved {
  from = module.kiorex_platform
  to   = module.kiorly_platform
}
