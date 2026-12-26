"""Remember what each podcast is about, to suggest similar ones."""

import sqlalchemy as sa
from alembic import op

revision = "0085_podcast_categories"
down_revision = "0084_podcasts"
branch_labels = depends_on = None


def upgrade():
    op.add_column("podcasts", sa.Column("category", sa.String(100)))
    # Unchanged feeds are normally skipped; read them once more to learn their category.
    op.execute("UPDATE podcasts SET etag = NULL, last_modified = NULL")


def downgrade():
    op.drop_column("podcasts", "category")
