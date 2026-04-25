export interface EmailTemplate<TData> {
  subject: (data: TData) => string;
  text: (data: TData) => string;
  html: (data: TData) => string;
}
