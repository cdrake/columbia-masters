"""Tests for the LMSC table that onboarding uses to fill in tenant.json `lmscId`."""

from usms_scraper.lmscs import LMSCS
from usms_scraper.tenants import load_tenants


def test_lmsc_table_has_every_lmsc():
    assert len(LMSCS) == 51
    assert LMSCS["55"] == "South Carolina" and LMSCS["38"] == "Pacific"


def test_every_tenant_uses_a_known_lmsc():
    for tenant in load_tenants():
        assert tenant.lmsc_id in LMSCS, tenant.slug
