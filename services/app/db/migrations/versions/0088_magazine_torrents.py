"""Optional torrent route and durable pending transfer for magazine subscriptions."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0088_magazine_torrents"
down_revision = "0087_magazine_subscriptions"
branch_labels = depends_on = None
depends_on = None


def upgrade():
    op.add_column("magazine_subscriptions", sa.Column("torrent", JSONB()))


def downgrade():
    op.drop_column("magazine_subscriptions", "torrent")
