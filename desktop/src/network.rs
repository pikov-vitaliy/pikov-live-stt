// Copyright 2026 Vitaly Pikov. SPDX-License-Identifier: Apache-2.0.

//! Under which addresses other computers may find this one.

use std::net::Ipv4Addr;

use windows::Win32::NetworkManagement::IpHelper::{
    GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST,
    GetAdaptersAddresses, IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211, IP_ADAPTER_ADDRESSES_LH,
};
use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN, SOCKET_ADDRESS};

#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    pub ip: Ipv4Addr,
    /// The name of the network connection in Windows.
    pub name: String,
    /// A network card or Wi-Fi with a router behind it, as at home or in an office.
    /// Connections inside this computer and tunnels are not.
    pub common: bool,
}

/// The addresses of this computer, the likely one first.
pub fn places() -> windows::core::Result<Vec<Place>> {
    let flags = GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_SKIP_MULTICAST;
    // Windows asks for 15 KB at once. The list may still grow between two questions.
    let mut size = 15_000_u32;
    let mut room: Vec<u64> = Vec::new();
    let mut code = 0;
    for _ in 0..4 {
        room = vec![0; (size as usize).div_ceil(8)];
        // SAFETY: `room` has `size` bytes, aligned for the structures that Windows puts there.
        code =
            unsafe { GetAdaptersAddresses(AF_INET.0.into(), flags, None, Some(room.as_mut_ptr().cast()), &mut size) };
        if code != windows::Win32::Foundation::ERROR_BUFFER_OVERFLOW.0 {
            break;
        }
    }
    windows::Win32::Foundation::WIN32_ERROR(code).ok()?;
    let mut found = Vec::new();
    let mut next = room.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
    // SAFETY: Windows filled `room` with a list that ends with a null pointer and points only into `room`.
    while let Some(adapter) = unsafe { next.as_ref() } {
        next = adapter.Next;
        if adapter.OperStatus != IfOperStatusUp {
            continue;
        }
        let card = [IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211].contains(&adapter.IfType);
        // SAFETY: as above.
        let (name, router) =
            unsafe { (adapter.FriendlyName.to_string().unwrap_or_default(), !adapter.FirstGatewayAddress.is_null()) };
        let mut entry = adapter.FirstUnicastAddress;
        // SAFETY: as above.
        while let Some(address) = unsafe { entry.as_ref() } {
            entry = address.Next;
            if let Some(ip) = v4(&address.Address).filter(|ip| !ip.is_loopback() && !ip.is_link_local()) {
                found.push(Place { ip, name: name.clone(), common: card && router });
            }
        }
    }
    found.sort_by_key(|place| !place.common);
    Ok(found)
}

fn v4(address: &SOCKET_ADDRESS) -> Option<Ipv4Addr> {
    // SAFETY: the family says which structure is there.
    unsafe {
        let socket = address.lpSockaddr.as_ref()?;
        (socket.sa_family == AF_INET)
            .then(|| Ipv4Addr::from(u32::from_be((*address.lpSockaddr.cast::<SOCKADDR_IN>()).sin_addr.S_un.S_addr)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_addresses_are_those_of_this_computer_and_the_common_ones_come_first() {
        let places = places().unwrap();
        // The same question asked in another way. It may also know connections that are down.
        let name = std::env::var("COMPUTERNAME").unwrap();
        let known: Vec<_> = std::net::ToSocketAddrs::to_socket_addrs(&(name, 1))
            .into_iter()
            .flatten()
            .filter_map(|at| match at.ip() {
                std::net::IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_link_local() => Some(ip),
                _ => None,
            })
            .collect();
        assert!(
            known.is_empty() || places.is_empty() || places.iter().any(|place| known.contains(&place.ip)),
            "{known:?} {places:?}"
        );
        assert!(places.iter().all(|place| !place.name.is_empty()));
        assert!(places.is_sorted_by_key(|place| !place.common));
    }
}
