use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

pub fn verify_internal_token(expected: &str, provided: Option<&str>) -> bool {
    let Some(candidate) = provided else {
        return false;
    };
    let a = expected.as_bytes();
    let b = candidate.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    a.ct_eq(b).into()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn validate_target_workspace_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("target_workspace_path must not be empty".to_string());
    }
    if trimmed.contains('\0') {
        return Err("target_workspace_path contains null byte".to_string());
    }
    if trimmed.starts_with("\\\\") || trimmed.starts_with("//") {
        return Err("UNC network paths are prohibited for workspace execution".to_string());
    }
    let path = Path::new(trimmed);
    if !path.exists() {
        return Err(format!("target_workspace_path does not exist: {trimmed}"));
    }
    if !path.is_dir() {
        return Err(format!(
            "target_workspace_path is not a directory: {trimmed}"
        ));
    }
    path.canonicalize()
        .map_err(|e| format!("failed to canonicalize target_workspace_path: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_time_token_verification_works() {
        assert!(verify_internal_token(
            "secret-token-123456",
            Some("secret-token-123456")
        ));
        assert!(!verify_internal_token(
            "secret-token-123456",
            Some("secret-token-123457")
        ));
        assert!(!verify_internal_token("secret-token-123456", Some("short")));
        assert!(!verify_internal_token("secret-token-123456", None));
    }

    #[test]
    fn rejects_unc_workspace_paths() {
        assert!(validate_target_workspace_path("\\\\evil\\share").is_err());
    }
}
