//! The five fields of a cron line, read on this computer's clock.
use chrono::{DateTime, Datelike, Duration, Local, TimeZone, Timelike};

const DAYS: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

pub struct Cron {
    minutes: u64,
    hours: u64,
    days: u64,
    months: u64,
    weekdays: u64,
    /// With both a day and a weekday, either one is enough. Cron has always read it that way.
    either: bool,
}

fn number(text: &str, names: &[&str], first: u32) -> Option<u32> {
    let lower = text.to_ascii_lowercase();
    names.iter().position(|name| *name == lower).map(|at| at as u32 + first).or_else(|| text.parse().ok())
}

/// One field as a set of bits.
fn field(text: &str, from: u32, to: u32, names: &[&str]) -> Option<u64> {
    let mut set = 0u64;
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((range, step)) => (range, step.parse::<u32>().ok().filter(|step| *step > 0)?),
            None => (part, 1),
        };
        let (low, high) = if range == "*" {
            (from, to)
        } else if let Some((low, high)) = range.split_once('-') {
            (number(low, names, from)?, number(high, names, from)?)
        } else {
            let one = number(range, names, from)?;
            // `5/10` means from 5 on.
            (one, if part.contains('/') { to } else { one })
        };
        if low < from || high > to || low > high {
            return None;
        }
        set |= (low..=high).step_by(step as usize).fold(0, |set, value| set | 1 << value);
    }
    (set != 0).then_some(set)
}

impl Cron {
    pub fn parse(line: &str) -> Result<Self, String> {
        let wrong = "Write five fields: minute, hour, day, month, weekday. For example 0 9 1 * *.";
        let fields: Vec<&str> = line.split_whitespace().collect();
        let [minutes, hours, days, months, weekdays] = fields[..] else { return Err(wrong.into()) };
        let read = || {
            // Sunday is 0 and also 7.
            let weekday = field(weekdays, 0, 7, &DAYS)?;
            Some(Self {
                minutes: field(minutes, 0, 59, &[])?,
                hours: field(hours, 0, 23, &[])?,
                days: field(days, 1, 31, &[])?,
                months: field(months, 1, 12, &MONTHS)?,
                weekdays: if weekday & (1 << 7) != 0 { weekday | 1 } else { weekday },
                either: !days.starts_with('*') && !weekdays.starts_with('*'),
            })
        };
        read().ok_or_else(|| wrong.into())
    }

    fn day(&self, date: chrono::NaiveDate) -> bool {
        let day = self.days & (1 << date.day()) != 0;
        let weekday = self.weekdays & (1 << date.weekday().num_days_from_sunday()) != 0;
        self.months & (1 << date.month()) != 0 && if self.either { day || weekday } else { day && weekday }
    }

    pub fn next(&self, after: i64) -> Option<i64> {
        let start: DateTime<Local> = Local.timestamp_millis_opt(after).single()?;
        let first = start.date_naive();
        // Long enough for 29 February.
        for offset in 0..=(366 * 8) {
            let date = first + Duration::days(offset);
            if !self.day(date) {
                continue;
            }
            for hour in (0..24).filter(|hour| self.hours & (1 << hour) != 0) {
                if offset == 0 && hour < start.hour() {
                    continue;
                }
                for minute in (0..60).filter(|minute| self.minutes & (1 << minute) != 0) {
                    // A time the clocks skip in spring does not exist, so it is passed over.
                    let at = date.and_hms_opt(hour, minute, 0).and_then(|time| Local.from_local_datetime(&time).earliest());
                    if let Some(at) = at.map(|at| at.timestamp_millis()).filter(|at| *at > after) {
                        return Some(at);
                    }
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> i64 {
        let time = chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap();
        Local.from_local_datetime(&time).earliest().unwrap().timestamp_millis()
    }
    fn next(line: &str, after: &str) -> String {
        let next = Cron::parse(line).unwrap().next(at(after)).unwrap();
        Local.timestamp_millis_opt(next).unwrap().format("%Y-%m-%d %H:%M").to_string()
    }

    #[test]
    fn finds_the_next_time() {
        assert_eq!(next("0 9 1 * *", "2027-01-01 09:00"), "2027-02-01 09:00");
        assert_eq!(next("*/15 * * * *", "2027-01-01 09:07"), "2027-01-01 09:15");
        assert_eq!(next("30 18 * * mon-fri", "2027-01-01 19:00"), "2027-01-04 18:30");
        assert_eq!(next("0 0 29 feb *", "2027-01-01 00:00"), "2028-02-29 00:00");
        assert_eq!(next("5/20 8,20 * * *", "2027-01-01 08:46"), "2027-01-01 20:05");
        // Sunday by either number, and a day or a weekday when both are given.
        assert_eq!(next("0 8 * * 7", "2027-01-01 08:00"), next("0 8 * * 0", "2027-01-01 08:00"));
        assert_eq!(next("0 8 13 * fri", "2027-01-02 08:00"), "2027-01-08 08:00");
        assert!(Cron::parse("0 0 31 2 *").unwrap().next(at("2027-01-01 00:00")).is_none());
    }

    #[test]
    fn refuses_what_it_cannot_read() {
        for line in ["", "* * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "5-1 * * * *", "*/0 * * * *", "@daily", "a b c d e", "* * * * * *"] {
            assert!(Cron::parse(line).is_err(), "{line}");
        }
    }
}
