//! Units and conversions, all exact integers or exact decimals (no floats).
//!
//! - Prices and sizes on Elysium are `u64` times 1e8 ("e8").
//! - Money on Elysium is micro-USD ("micros", 1 USD = 1,000,000).
//! - HyperCore takes and sends decimal strings; a price must sit on the asset's grid
//!   (`6 - szDecimals` places and at most 5 significant figures, a whole price always allowed)
//!   and a size keeps `szDecimals` places.

use df_hyperliquid_core::markets::Side;
use df_hyperliquid_core::utils::{Dec, Grid, Round};

/// Places of an e8 value.
pub const E8_PLACES: u32 = 8;
/// Places of a micro-USD value.
pub const MICRO_PLACES: u32 = 6;
/// price e8 * size e8 is USD times 1e16; dividing by this gives micro-USD.
pub const E16_PER_MICRO: i128 = 10_000_000_000;

/// An e8 integer as an exact decimal.
pub fn e8_to_dec(value: i128) -> Option<Dec> {
    Dec::new(value, E8_PLACES)
}

/// An e8 integer as the shortest decimal string: 150000000 is "1.5".
pub fn e8_to_string(value: i128) -> String {
    e8_to_dec(value).map_or_else(|| value.to_string(), Dec::to_wire)
}

/// A decimal as an e8 integer, rounded as asked.
pub fn dec_to_e8(value: Dec, round: Round) -> Option<i128> {
    value.units_at(E8_PLACES, round)
}

/// A decimal as a non-negative e8 `u64`, rounded as asked.
pub fn dec_to_e8_u64(value: Dec, round: Round) -> Option<u64> {
    dec_to_e8(value, round).and_then(|units| u64::try_from(units).ok())
}

/// A decimal number of USD as micro-USD, rounded as asked.
pub fn dec_to_micros(value: Dec, round: Round) -> Option<i128> {
    value.units_at(MICRO_PLACES, round)
}

/// A decimal number of USD as micro-USD, rounded toward negative infinity, so a negative equity
/// is never shown higher than it is. (The SDK's `Round::Down` is toward zero.)
pub fn dec_to_micros_floor(value: Dec) -> Option<i128> {
    let round = if value.is_negative() { Round::Up } else { Round::Down };
    dec_to_micros(value, round)
}

/// Notional of an order in micro-USD, as the contract computes it: `limitPx * sz / 1e10`.
pub fn notional_micros(px_e8: u64, sz_e8: u64) -> u128 {
    u128::from(px_e8) * u128::from(sz_e8) / 10_000_000_000
}

/// USD times 1e16 to micro-USD, rounded toward negative infinity.
pub fn e16_to_micros_floor(value: i128) -> i128 {
    value.div_euclid(E16_PER_MICRO)
}

/// `value * num / den` rounded up for non-negative inputs (fees round against the trader).
pub fn mul_div_ceil(value: i128, num: i128, den: i128) -> Option<i128> {
    let product = value.checked_mul(num)?;
    if den <= 0 {
        return None;
    }
    let quotient = product.div_euclid(den);
    let rest = product.rem_euclid(den);
    if rest == 0 { Some(quotient) } else { quotient.checked_add(1) }
}

/// The side an order trades on.
pub fn side(is_buy: bool) -> Side {
    if is_buy { Side::Buy } else { Side::Sell }
}

/// A limit price in e8 put on a perp's HyperCore grid, never against the trader: a buy rounds
/// down and a sell rounds up. `None` when nothing positive is left.
pub fn round_px_e8(px_e8: u64, sz_decimals: u32, is_buy: bool) -> Option<u64> {
    let price = e8_to_dec(i128::from(px_e8))?;
    let on_grid = Grid::perp(sz_decimals).price(price, side(is_buy))?;
    // A price on the grid has at most 6 places, so the e8 form is exact.
    dec_to_e8_u64(on_grid, Round::Down)
}

/// A size in e8 cut toward zero to a perp's `szDecimals`. `None` when nothing is left.
pub fn round_sz_e8(sz_e8: u64, sz_decimals: u32) -> Option<u64> {
    let size = e8_to_dec(i128::from(sz_e8))?;
    let on_grid = Grid::perp(sz_decimals).size(size)?;
    dec_to_e8_u64(on_grid, Round::Down)
}

/// A market order's bound in e8: `reference` moved by `slippage_bps` on the side that costs more,
/// rounded back toward the reference onto the grid.
pub fn market_bound_e8(reference: Dec, slippage_bps: u32, sz_decimals: u32, is_buy: bool) -> Option<u64> {
    let slippage = Dec::new(i128::from(slippage_bps), 4)?;
    let bound = Grid::perp(sz_decimals).market_bound(reference, slippage, side(is_buy)).ok()?;
    dec_to_e8_u64(bound, Round::Down)
}

/// Clamps an i128 into i64.
pub fn clamp_i64(value: i128) -> i64 {
    i64::try_from(value).unwrap_or(if value < 0 { i64::MIN } else { i64::MAX })
}

/// Clamps a non-negative i128 into u64 (negative values become 0).
pub fn clamp_u64(value: i128) -> u64 {
    if value <= 0 { 0 } else { u64::try_from(value).unwrap_or(u64::MAX) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dec(text: &str) -> Dec {
        text.parse().unwrap_or(Dec::ZERO)
    }

    #[test]
    fn e8_strings() {
        assert_eq!(e8_to_string(150_000_000), "1.5");
        assert_eq!(e8_to_string(9_512_345_000_000), "95123.45");
        assert_eq!(e8_to_string(1), "0.00000001");
        assert_eq!(e8_to_string(0), "0");
        assert_eq!(e8_to_string(-250_000_000), "-2.5");
    }

    #[test]
    fn decimal_to_e8_rounding() {
        assert_eq!(dec_to_e8(dec("1.123456789"), Round::Down), Some(112_345_678));
        assert_eq!(dec_to_e8(dec("1.123456789"), Round::Up), Some(112_345_679));
        assert_eq!(dec_to_e8_u64(dec("-1"), Round::Down), None);
    }

    fn usd_str_to_micros(text: &str) -> Option<i128> {
        let value: Dec = text.parse().ok()?;
        dec_to_micros_floor(value)
    }

    #[test]
    fn usd_strings_to_micros() {
        assert_eq!(usd_str_to_micros("100000.0"), Some(100_000_000_000));
        assert_eq!(usd_str_to_micros("12.3456789"), Some(12_345_678));
        // Negative equity stays negative and rounds toward negative infinity.
        assert_eq!(usd_str_to_micros("-5.0000001"), Some(-5_000_001));
        assert_eq!(usd_str_to_micros("-0.5"), Some(-500_000));
        assert_eq!(usd_str_to_micros("abc"), None);
    }

    #[test]
    fn notional_matches_contract() {
        // 1.5 BTC at 95,123.45 USD = 142,685.175 USD.
        assert_eq!(notional_micros(9_512_345_000_000, 150_000_000), 142_685_175_000);
        assert_eq!(notional_micros(0, 150_000_000), 0);
    }

    #[test]
    fn e16_floor_handles_negative() {
        assert_eq!(e16_to_micros_floor(25_000_000_000), 2);
        assert_eq!(e16_to_micros_floor(-1), -1);
        assert_eq!(e16_to_micros_floor(-10_000_000_000), -1);
        assert_eq!(e16_to_micros_floor(-10_000_000_001), -2);
    }

    #[test]
    fn fees_round_up() {
        assert_eq!(mul_div_ceil(100, 45, 100_000), Some(1));
        assert_eq!(mul_div_ceil(100_000, 45, 100_000), Some(45));
        assert_eq!(mul_div_ceil(0, 45, 100_000), Some(0));
        assert_eq!(mul_div_ceil(1, 1, 0), None);
    }

    #[test]
    fn price_grid_five_significant_figures() {
        // BTC: szDecimals 5, so 1 place, and 5 significant figures.
        // 95123.456 buy rounds down to 95123, sell rounds up to 95124.
        assert_eq!(round_px_e8(9_512_345_600_000, 5, true), Some(9_512_300_000_000));
        assert_eq!(round_px_e8(9_512_345_600_000, 5, false), Some(9_512_400_000_000));
        // A whole price over 5 figures is taken as it is.
        assert_eq!(round_px_e8(12_345_600_000_000, 5, true), Some(12_345_600_000_000));
        // ETH: szDecimals 4, so 2 places: 3456.789 has 4 whole digits, 5 figures leave 1 place.
        assert_eq!(round_px_e8(345_678_900_000, 4, true), Some(345_670_000_000));
        assert_eq!(round_px_e8(345_678_900_000, 4, false), Some(345_680_000_000));
        // A small coin, szDecimals 0: 6 places allowed, 5 figures: 0.0123456 -> 0.012345 / 0.012346.
        assert_eq!(round_px_e8(1_234_560, 0, true), Some(1_234_500));
        assert_eq!(round_px_e8(1_234_560, 0, false), Some(1_234_600));
        // Already on the grid: unchanged.
        assert_eq!(round_px_e8(9_512_300_000_000, 5, true), Some(9_512_300_000_000));
        // Nothing left.
        assert_eq!(round_px_e8(1, 5, true), None);
        assert_eq!(round_px_e8(0, 5, true), None);
    }

    #[test]
    fn size_grid_cuts_toward_zero() {
        assert_eq!(round_sz_e8(123_456_789, 5), Some(123_456_000));
        assert_eq!(round_sz_e8(123_456_789, 0), Some(100_000_000));
        assert_eq!(round_sz_e8(99_999_999, 0), None);
        assert_eq!(round_sz_e8(0, 3), None);
    }

    #[test]
    fn market_bounds() {
        // 5% over 100 for a buy is 105; 5% under for a sell is 95.
        assert_eq!(market_bound_e8(dec("100"), 500, 2, true), Some(10_500_000_000));
        assert_eq!(market_bound_e8(dec("100"), 500, 2, false), Some(9_500_000_000));
        // Rounded back toward the reference: 95123.5 * 1.05 = 99879.675 -> 99879 for a buy.
        assert_eq!(market_bound_e8(dec("95123.5"), 500, 5, true), Some(9_987_900_000_000));
        // Over 50% slippage is refused.
        assert_eq!(market_bound_e8(dec("100"), 5_001, 2, true), None);
    }

    #[test]
    fn clamps() {
        assert_eq!(clamp_i64(i128::MAX), i64::MAX);
        assert_eq!(clamp_i64(i128::MIN), i64::MIN);
        assert_eq!(clamp_i64(-5), -5);
        assert_eq!(clamp_u64(-5), 0);
        assert_eq!(clamp_u64(7), 7);
    }
}
