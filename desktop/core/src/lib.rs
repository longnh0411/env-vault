pub mod env_file;
pub mod store;
pub mod vault;

pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut buf = vec![0u8; n];
    getrandom::getrandom(&mut buf).expect("OS random source unavailable");
    buf
}
