"""Podcasts, their episodes, and each listener's follows and positions."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0084_podcasts"
down_revision = "0083_reading_apps_and_upgrades"
branch_labels = depends_on = None


def _identity():
    return (
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )


def _link(name, target, **options):
    return sa.Column(name, UUID(as_uuid=True), sa.ForeignKey(target, ondelete="CASCADE"), **options)


def upgrade():
    op.create_table(
        "podcasts",
        *_identity(),
        sa.Column("feed_url", sa.Text, nullable=False, unique=True),
        sa.Column("title", sa.String(500), nullable=False),
        sa.Column("author", sa.String(500)),
        sa.Column("description", sa.Text),
        sa.Column("artwork_url", sa.Text),
        sa.Column("etag", sa.String(500)),
        sa.Column("last_modified", sa.String(200)),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("error", sa.String(300)),
    )
    op.create_table(
        "podcast_episodes",
        *_identity(),
        _link("podcast_id", "podcasts.id", nullable=False),
        sa.Column("guid", sa.String(64), nullable=False),
        sa.Column("title", sa.String(500), nullable=False),
        sa.Column("description", sa.Text),
        sa.Column("artwork_url", sa.Text),
        sa.Column("audio_url", sa.Text, nullable=False),
        sa.Column("audio_format", sa.String(20), nullable=False),
        sa.Column("duration", sa.Integer),
        sa.Column("published_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("podcast_id", "guid"),
    )
    op.create_index(
        "ix_podcast_episodes_newest", "podcast_episodes", ["podcast_id", "published_at"]
    )
    op.create_table(
        "podcast_follows",
        _link("user_id", "users.id", primary_key=True),
        _link("podcast_id", "podcasts.id", primary_key=True, index=True),
        sa.Column(
            "followed_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )
    op.create_table(
        "podcast_progress",
        _link("user_id", "users.id", primary_key=True),
        _link("episode_id", "podcast_episodes.id", primary_key=True, index=True),
        sa.Column("seconds", sa.Float, nullable=False),
        sa.Column("fraction", sa.Float, nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    for name in ("podcast_progress", "podcast_follows", "podcast_episodes", "podcasts"):
        op.drop_table(name)
