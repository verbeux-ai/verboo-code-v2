//! Systems where the product does not control applications yet.
use crate::{
    engine::{Access, App, Button, Desktop, Point, Program, Window},
    picture::Pixels,
    Fault, Result,
};

pub(crate) struct System;

const UNAVAILABLE: Fault = Fault("desktop_unavailable");

impl Desktop for System {
    fn access(&self) -> Access { Access { capture: false, input: false } }
    fn windows(&self) -> Result<Vec<Window>> { Err(UNAVAILABLE) }
    fn activate(&self, _: &Window) -> Result<()> { Err(UNAVAILABLE) }
    fn focused(&self, _: &Window) -> bool { false }
    fn front(&self) -> Option<Program> { None }
    fn owner_at(&self, _: Point) -> Option<Program> { None }
    fn reachable(&self, _: &Window) -> Result<()> { Err(UNAVAILABLE) }
    fn capture(&self, _: &Window, _: usize, _: usize) -> Result<Pixels> { Err(UNAVAILABLE) }
    fn captures_behind(&self) -> bool { false }
    fn scale(&self, _: &Window) -> f64 { 1.0 }
    fn find(&self, _: &str) -> Result<App> { Err(UNAVAILABLE) }
    fn open(&self, _: &App) -> Result<()> { Err(UNAVAILABLE) }
    fn move_to(&self, _: Point) -> Result<()> { Err(UNAVAILABLE) }
    fn drag_to(&self, _: Point) -> Result<()> { Err(UNAVAILABLE) }
    fn button(&self, _: Point, _: Button, _: bool, _: u8) -> Result<()> { Err(UNAVAILABLE) }
    fn scroll(&self, _: i32, _: i32) -> Result<()> { Err(UNAVAILABLE) }
    fn keys(&self, _: &[String]) -> Result<()> { Err(UNAVAILABLE) }
    fn text(&self, _: &str) -> Result<()> { Err(UNAVAILABLE) }
}
