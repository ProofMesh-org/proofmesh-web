//! Data access layer: Host gateway, ETag cache, static asset & config stores, and mock repo.

pub mod cache;
pub mod dto;
pub mod gateway;
pub mod mock;
pub mod store;

pub use cache::{CachedEntry, EtagCache};
pub use dto::{ForwardHeaders, RawResponse, RuntimeConfig, StaticAsset};
pub use gateway::{HostGateway, HttpHostGateway, DEFAULT_GET_TIMEOUT};
pub use mock::MockHostGateway;
pub use store::{AssetStore, ConfigStore, FsAssetStore, StaticConfigStore};
