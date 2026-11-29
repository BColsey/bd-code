// The same file the web client's boot shell shows as its logo (index.html).
const APP_MARK_ICON_SRC = "/apple-touch-icon.png";

export function AppMarkIcon(props: { readonly className?: string }) {
  return <img src={APP_MARK_ICON_SRC} alt="" aria-hidden className={props.className} />;
}
